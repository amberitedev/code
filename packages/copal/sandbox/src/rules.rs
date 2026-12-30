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
    /// On Linux and macOS this includes every program on this computer.
    pub internet: bool,
    /// (Windows only) Every program on this computer. Other sandboxes with the same
    /// `app_container_name`, and [`SandboxCommand::local_programs`](crate::SandboxCommand::local_programs),
    /// need no permission. This does, from an administrator, once. See
    /// [`SandboxCommand::may_elevate`](crate::SandboxCommand::may_elevate).
    pub this_computer: bool,
}

impl SandboxRules {
    pub(crate) fn path_rules(&self) -> impl Iterator<Item = PathRule> {
        self.paths.iter().chain(&self.never).cloned()
    }
}
