//! What the machine and each running server's Java use now. CPU use is the change between two
//! samples, so a task samples every few seconds and requests read the last sample.

use std::{
    collections::{HashMap, HashSet},
    sync::{MutexGuard, Weak},
    time::Duration,
};

use sysinfo::{
    MemoryRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate, System,
};
use tracing::warn;

use super::{
    Phase, Servers,
    shim::{self, RunRecord},
};

const EVERY: Duration = Duration::from_secs(5);
const MB: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MachineUse {
    pub memory_used_mb: Option<u64>,
    /// Percent of all threads. `None` until sampled twice.
    pub cpu_percent: Option<f32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ServerUse {
    pub memory_mb: u64,
    /// Percent of all the machine's threads. `None` until this Java was sampled twice.
    pub cpu_percent: Option<f32>,
}

/// The last sample.
#[derive(Debug, Default)]
pub(super) struct Usage {
    machine: MachineUse,
    servers: HashMap<String, ServerUse>,
}

/// Measures only the CPU, the memory, and the Java processes it is asked about.
struct Sampler {
    system: System,
    /// Each server's Java at the last sample, whose CPU use the next sample can tell.
    seen: HashMap<String, u32>,
    warm: bool,
}

impl Sampler {
    fn new() -> Self {
        Self {
            system: System::new(),
            seen: HashMap::new(),
            warm: false,
        }
    }

    /// Sample the machine and `javas`, each server's Java pid. Blocks while it reads the OS.
    fn sample(&mut self, javas: HashMap<String, u32>) -> Usage {
        // The pids of the last sample too, so the ones that ended are dropped. Each once: sysinfo
        // drops a pid it is asked to refresh twice.
        let pids: Vec<Pid> = javas
            .values()
            .chain(self.seen.values())
            .copied()
            .collect::<HashSet<_>>()
            .into_iter()
            .map(Pid::from_u32)
            .collect();
        self.system.refresh_cpu_usage();
        self.system
            .refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&pids),
            true,
            ProcessRefreshKind::nothing().with_cpu().with_memory(),
        );
        let threads = self.system.cpus().len();
        let servers = javas
            .iter()
            .filter_map(|(id, &pid)| {
                let process = self.system.process(Pid::from_u32(pid))?;
                let again = self.seen.get(id) == Some(&pid);
                Some((
                    id.clone(),
                    ServerUse {
                        memory_mb: process.memory() / MB,
                        cpu_percent: again
                            .then(|| of_machine(process.cpu_usage(), threads)),
                    },
                ))
            })
            .collect();
        let used = self.system.used_memory();
        let machine = MachineUse {
            memory_used_mb: (used > 0).then_some(used / MB),
            cpu_percent: self
                .warm
                .then(|| tenths(self.system.global_cpu_usage())),
        };
        self.seen = javas;
        self.warm = true;
        Usage { machine, servers }
    }
}

/// A process's CPU use, which counts 100 for each thread it keeps busy, as a percent of all
/// `threads`.
fn of_machine(process_percent: f32, threads: usize) -> f32 {
    tenths((process_percent / threads.max(1) as f32).clamp(0.0, 100.0))
}

fn tenths(percent: f32) -> f32 {
    (percent * 10.0).round() / 10.0
}

impl Servers {
    fn usage(&self) -> MutexGuard<'_, Usage> {
        self.usage.lock().expect("not poisoned")
    }

    pub fn machine_use(&self) -> MachineUse {
        self.usage().machine
    }

    /// `None` while the server does not run, and until its Java was sampled.
    pub fn server_use(&self, id: &str) -> Option<ServerUse> {
        // The sample can be a few seconds older than the server's end.
        self.phase(id)?;
        self.usage().servers.get(id).copied()
    }

    /// Sample every [`EVERY`] while the Core runs.
    pub(super) async fn sample_usage(me: Weak<Self>) {
        let mut sampler = Sampler::new();
        let mut tick = tokio::time::interval(EVERY);
        loop {
            tick.tick().await;
            let Some(servers) = me.upgrade() else { return };
            let javas = servers.javas();
            let sampled = tokio::task::spawn_blocking(move || {
                let usage = sampler.sample(javas);
                (sampler, usage)
            })
            .await;
            let usage;
            (sampler, usage) = match sampled {
                Ok(sampled) => sampled,
                Err(error) => {
                    warn!(%error, "could not measure CPU and memory use");
                    return;
                }
            };
            let changed = {
                let mut was = servers.usage();
                let changed = was.servers != usage.servers;
                *was = usage;
                changed
            };
            if changed {
                servers.list_changed();
            }
        }
    }

    /// The Java pid of each server whose shim runs Java, as its shim recorded it.
    fn javas(&self) -> HashMap<String, u32> {
        self.phases()
            .into_iter()
            .filter(|(_, phase)| {
                matches!(phase, Phase::Running | Phase::Stopping)
            })
            .filter_map(|(id, _)| {
                let record: RunRecord =
                    shim::read_versioned(&self.paths.run_record(&id)).ok()?;
                Some((id, record.java_pid))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::servers::Live;

    #[test]
    fn a_process_counts_against_every_thread() {
        assert_eq!(of_machine(100.0, 4), 25.0);
        assert_eq!(of_machine(800.0, 8), 100.0);
        assert_eq!(of_machine(10.0, 3), 3.3);
        assert_eq!(of_machine(50.0, 0), 50.0);
        assert_eq!(of_machine(-1.0, 4), 0.0);
    }

    #[test]
    fn cpu_use_waits_for_a_second_sample_and_ended_javas_drop() {
        let mut sampler = Sampler::new();
        let me = std::process::id();
        let first = sampler.sample(HashMap::from([("a".into(), me)]));
        assert_eq!(first.machine.cpu_percent, None);
        assert!(first.machine.memory_used_mb.is_some_and(|mb| mb > 0));
        let a = first.servers["a"];
        assert!(a.memory_mb > 0);
        assert_eq!(a.cpu_percent, None);

        let second = sampler
            .sample(HashMap::from([("a".into(), me), ("b".into(), u32::MAX)]));
        assert!(second.machine.cpu_percent.is_some());
        assert!(second.servers["a"].cpu_percent.is_some());
        assert!(!second.servers.contains_key("b"));
    }

    #[tokio::test]
    async fn a_server_that_does_not_run_uses_nothing() {
        let (_dir, servers) = crate::servers::tests::servers().await;
        let used = ServerUse {
            memory_mb: 900,
            cpu_percent: Some(12.5),
        };
        servers.usage().servers.insert("a".into(), used);
        assert_eq!(servers.server_use("a"), None);
        servers.live().insert(
            "a".into(),
            Live {
                phase: Phase::Running,
                child: None,
            },
        );
        assert_eq!(servers.server_use("a"), Some(used));
    }
}
