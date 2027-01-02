use std::{collections::BTreeSet, path::PathBuf};

use serde::{Deserialize, Serialize};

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
    /// Host folders that it may read and write, besides those of its command.
    pub folders: Vec<PathBuf>,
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
    /// On Windows this is only for Java, and needs a
    /// [`helper_dir`](crate::SandboxCommand::helper_dir). Sandboxes with the same `app_container_name`
    /// reach each other, and [`SandboxCommand::local_programs`](crate::SandboxCommand::local_programs),
    /// also without this.
    pub this_computer: bool,
    /// (macOS only) Ports that it may not listen on, over TCP or UDP and at any address.
    ///
    /// macOS lets programs of the same account share a port, and the one with the more exact address
    /// gets the visitors. So name the ports of the launcher and of every other server here, also those
    /// that another server may get later: a running sandbox keeps the rules it started with.
    ///
    /// It can still hold such a port without listening. Visitors then reach nobody, and it can read what
    /// they send over UDP. When nobody else had the port yet, it can answer them over UDP too. With a port
    /// in here it can't receive multicasts.
    pub never_listen: BTreeSet<u16>,
    /// A window, the graphics card, sound, the microphone, controllers and the services of the
    /// desktop, such as notifications. Windows gives these to every sandbox.
    pub desktop: bool,
    /// (Linux only) Which [portals] of the desktop can be used, without `org.freedesktop.portal.`.
    ///
    /// [portals]: https://flatpak.github.io/xdg-desktop-portal/docs/api-reference.html
    pub portals: Vec<String>,
    /// What the launcher does for it, through [`api`](crate::api).
    pub requests: Requests,
}

/// What a sandboxed program can ask the launcher to do outside of the sandbox. Nothing by default.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Requests {
    /// What the links that it may open start with, such as `https://`. A `file:///` link also has to
    /// be to something that isn't blocked, and never runs a program.
    pub links: Vec<String>,
    /// Let the user choose files in a dialog, and give it those. macOS has its own dialogs for this,
    /// which always work.
    pub choose_files: bool,
    /// Give it the mods and packs that the user drops on its window. Only X11 needs this, everywhere
    /// else the system tells us of a drop.
    pub dropped_files: bool,
}

impl SandboxRules {
    pub(crate) fn path_rules(&self) -> impl Iterator<Item = PathRule> {
        self.paths.iter().chain(&self.never).cloned()
    }
}
