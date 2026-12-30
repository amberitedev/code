//! A server's memory, JVM flags, and restarts, which the App shows under performance.

use engine::state::{
    EditInstance, InstanceLaunchOverridesPatch, MemorySettings,
};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};
use shared::ApiError;

use super::{Core, CoreState, api_error, die, fail, not_found, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        GetPerformance, GetPerformanceError, SetFlags, SetFlagsError,
        SetMemory, SetMemoryError, SetRestarts, SetRestartsError,
    },
    servers::{memory, restarts, server_rows},
};

rsfx::import!({ InvalidInput } from "@amberite/contracts/engine");
rsfx::import!({ Action, Performance, ServerNotFound } from "@amberite/contracts/core");

/// The least memory a server may have.
pub const MIN_MEMORY_MB: u32 = 512;

/// The most flags a server may have.
const MAX_FLAGS: usize = 64;

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(
        builder,
        core,
        [get_performance, set_memory, set_flags, set_restarts]
    )
}

fn refuse<E: From<InvalidInput>>(message: impl Into<String>) -> Failure<E> {
    fail(InvalidInput {
        message: message.into(),
    })
}

impl Core {
    async fn performance<E: From<ServerNotFound>>(
        &self,
        id: &str,
    ) -> Result<Performance, Failure<E>> {
        let server = server_rows::get(&self.db, &self.engine, id)
            .await
            .map_err(die)?
            .ok_or_else(|| not_found(id))?;
        Ok(Performance {
            memory_mb: u32::try_from(server.memory_mb).unwrap_or(u32::MAX),
            custom_flags: server.jvm_flags.is_some(),
            flags: server.jvm_flags.unwrap_or_else(|| {
                memory::TUNED_FLAGS.map(String::from).to_vec()
            }),
            restarts: restarts::get(&self.db, id).await.map_err(die)?,
        })
    }

    async fn get_performance(
        &self,
        GetPerformance { server_id: id }: GetPerformance,
        call: RpcContext,
    ) -> Result<Performance, Failure<GetPerformanceError>> {
        self.on_server(&call, &id).await?;
        self.performance(&id).await
    }

    async fn set_memory(
        &self,
        SetMemory {
            server_id: id,
            memory_mb,
        }: SetMemory,
        call: RpcContext,
    ) -> Result<Performance, Failure<SetMemoryError>> {
        let caller = self.on_server(&call, &id).await?;
        if memory_mb < MIN_MEMORY_MB {
            return Err(refuse(format!(
                "A server needs at least {MIN_MEMORY_MB} MB."
            )));
        }
        let launch = InstanceLaunchOverridesPatch {
            memory: Some(Some(MemorySettings { maximum: memory_mb })),
            ..Default::default()
        };
        edit_launch(self, &id, launch).await.map_err(super::died)?;
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        self.performance(&id).await
    }

    async fn set_flags(
        &self,
        SetFlags {
            server_id: id,
            flags,
        }: SetFlags,
        call: RpcContext,
    ) -> Result<Performance, Failure<SetFlagsError>> {
        let caller = self.on_server(&call, &id).await?;
        if let Some(flags) = &flags
            && (flags.len() > MAX_FLAGS
                || flags
                    .iter()
                    .any(|flag| !flag.starts_with('-') || flag.trim() != flag))
        {
            return Err(refuse(format!(
                "Give at most {MAX_FLAGS} flags, each starting with - and without spaces around it."
            )));
        }
        let launch = InstanceLaunchOverridesPatch {
            extra_launch_args: Some(flags),
            ..Default::default()
        };
        edit_launch(self, &id, launch).await.map_err(super::died)?;
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        self.performance(&id).await
    }

    async fn set_restarts(
        &self,
        SetRestarts {
            server_id: id,
            restarts: chosen,
        }: SetRestarts,
        call: RpcContext,
    ) -> Result<Performance, Failure<SetRestartsError>> {
        let caller = self.on_server(&call, &id).await?;
        if chosen.smart_after_hours == Some(0) {
            return Err(refuse(
                "Smart restarts need at least an hour of uptime.",
            ));
        }
        restarts::set(&self.db, &id, &chosen).await.map_err(die)?;
        if !chosen.crash {
            // One may be waiting for an update to end.
            self.servers.owner_acted(&id);
        }
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        self.performance(&id).await
    }
}

/// Change the launch settings the server keeps on its engine instance. Its edit-instance call is
/// never served by a Core: it would set host paths and launch hooks.
pub(super) async fn edit_launch(
    state: &CoreState,
    id: &str,
    launch: InstanceLaunchOverridesPatch,
) -> Result<(), ApiError> {
    state
        .engine
        .instances
        .edit(
            id,
            EditInstance {
                launch_overrides: Some(launch),
                ..Default::default()
            },
        )
        .await
        .map(drop)
        .map_err(|error| api_error(error.into()))
}
