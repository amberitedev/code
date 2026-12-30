//! What Core knows about a server beyond its power state, and about the machine.

use std::sync::Arc;

use connect::diagnosis::Case;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, busy, die, unary};
use crate::{
    CoreRpcs,
    core_rpcs::{
        CheckReachability, CheckReachabilityError, GetInsight, GetInsightError,
        GetMachine, GetMachineError,
    },
    network::{
        diagnosis::Mark,
        forward::{self, Report},
    },
    servers::{ServerError, memory, server_rows},
};

rsfx::import!({
    Crash, Machine, Reach, ReachabilityCheck, ReachabilityReport, ServerInsight
} from "@amberite/contracts/core");

impl From<Report> for ReachabilityReport {
    fn from(report: Report) -> Self {
        let diagnosis = report.diagnosis;
        Self {
            state: match diagnosis.case {
                Case::Reachable => Reach::Reachable,
                Case::Unverified => Reach::Unverified,
                _ => Reach::Unreachable,
            },
            title: diagnosis.title,
            next_step: diagnosis.fix.first().cloned(),
            checks: diagnosis
                .checks
                .into_iter()
                .map(|check| ReachabilityCheck {
                    passed: match check.mark {
                        Mark::Pass => Some(true),
                        Mark::Fail => Some(false),
                        Mark::Skip => None,
                    },
                    text: check.text,
                })
                .collect(),
            found: diagnosis.found,
            fix: diagnosis.fix,
            checked_at: crate::access::at(report.at).into(),
        }
    }
}

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(
        builder,
        core,
        [get_insight, check_reachability, get_machine]
    )
}

impl Core {
    async fn get_insight(
        &self,
        GetInsight { server_id }: GetInsight,
        call: RpcContext,
    ) -> Result<ServerInsight, Failure<GetInsightError>> {
        self.on_server(&call, &server_id).await?;
        let last_crash: Option<(i64, Option<i32>, Option<String>)> =
            sqlx::query_as(
                "SELECT ended_at, exit_code, last_lines FROM runs \
                 WHERE server_id = ? AND outcome = 'crashed' ORDER BY ended_at DESC LIMIT 1",
            )
            .bind(&server_id)
            .fetch_optional(&self.db)
            .await
            .map_err(die)?;
        let live = self.servers.insight(&server_id).unwrap_or_default();
        Ok(ServerInsight {
            players: live.players.into_iter().collect(),
            players_checked: live.players_checked,
            frozen: live.frozen,
            answered_at: live
                .answered_at
                .map(|at| crate::access::at(at).into()),
            crash_restart_stopped: self.servers.gave_up(&server_id),
            last_crash: last_crash.map(|(at, exit_code, last_lines)| Crash {
                at: crate::access::at(at).into(),
                exit_code,
                last_lines: last_lines.unwrap_or_default(),
            }),
            reachability: self.network.report(&server_id).map(Into::into),
        })
    }

    /// Asks from outside whether players can reach the running server, and answers what it found.
    async fn check_reachability(
        &self,
        CheckReachability { server_id }: CheckReachability,
        call: RpcContext,
    ) -> Result<ReachabilityReport, Failure<CheckReachabilityError>> {
        self.on_server(&call, &server_id).await?;
        if self.servers.phase(&server_id).is_none() {
            return Err(busy(&server_id, ServerError::NotRunning));
        }
        let (network, servers, id) = (
            Arc::clone(&self.network),
            Arc::clone(&self.servers),
            server_id.clone(),
        );
        // Run to the end even if the caller leaves, so the next look finds the report.
        tokio::spawn(async move { network.check(&servers, &id).await })
            .await
            .map_err(die)?;
        self.servers.list_changed();
        self.network
            .report(&server_id)
            .map(Into::into)
            .ok_or_else(|| die("The check found nothing."))
    }

    async fn get_machine(
        &self,
        _: GetMachine,
        call: RpcContext,
    ) -> Result<Machine, Failure<GetMachineError>> {
        self.owner(&call).await?;
        let memory_mb = memory::machine_mb().await;
        let assigned_mb = server_rows::list(&self.db, &self.engine)
            .await
            .map_err(die)?
            .iter()
            .map(|server| u64::try_from(server.memory_mb).unwrap_or_default())
            .sum::<u64>();
        let warning = memory_mb
            .filter(|&machine| assigned_mb > machine)
            .map(|machine| {
                format!(
                    "The servers may use {assigned_mb} MB together, more than this machine's {machine} MB. Running them all at once can slow the machine down or stop servers."
                )
            });
        let used = self.servers.machine_use();
        Ok(Machine {
            memory_mb,
            memory_used_mb: used.memory_used_mb,
            cpu_percent: used.cpu_percent.map(f64::from),
            cpus: std::thread::available_parallelism().map_or(1, |cpus| {
                u32::try_from(cpus.get()).unwrap_or(u32::MAX)
            }),
            assigned_mb,
            warning,
            store_reachability: self
                .network
                .report(forward::CORE)
                .map(Into::into),
        })
    }
}
