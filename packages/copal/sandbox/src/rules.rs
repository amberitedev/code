use std::collections::BTreeSet;

use crate::{PathRule, util::SandboxArg};

/// Everything a sandboxed program may do, besides reaching the paths that its command gives it.
/// Nothing by default. The backends only translate this, so what they allow is decided here and in
/// [`SandboxRules::game`].
#[derive(Clone, Debug, Default)]
pub struct SandboxRules {
    /// Which host paths can be given to the sandbox, by its command or while it runs. Later ones
    /// take precedence.
    ///
    /// The command's paths can be inside of a soft blocked one, but can't be hard blocked or contain
    /// a blocked one. One it may write to becomes read-only if a rule blocks writing.
    pub paths: Vec<PathRule>,
    /// These take precedence over all of [`paths`](Self::paths).
    pub never: Vec<PathRule>,
    /// (Windows only) Registry keys inside of `HKEY_CURRENT_USER` which can be read. Keys which don't
    /// exist are ignored.
    pub registry_keys: Vec<String>,
    /// Names of environment variables copied from the host when present.
    pub environment: BTreeSet<SandboxArg>,
    /// The internet and the local network.
    pub internet: bool,
    /// Every program on this computer. Linux can't tell it from [`internet`](Self::internet), so a
    /// start with only one of them fails there.
    ///
    /// Windows needs [a permission](crate::SandboxEnv::allow_this_computer) for it, and starts without
    /// it until then. Once given, it holds for every sandbox with the same `app_container_name`, also
    /// without this. Those sandboxes reach each other, and
    /// [`SandboxCommand::local_programs`](crate::SandboxCommand::local_programs), in any case.
    pub this_computer: bool,
}

impl SandboxRules {
    pub(crate) fn path_rules(&self) -> impl Iterator<Item = PathRule> {
        self.paths.iter().chain(&self.never).cloned()
    }
}
