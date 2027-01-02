//! Looking after a sandbox again, after the program that started it has ended.

use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

use anyhow::Result;
use derive_more::Debug;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    SandboxHandle,
    api::{SandboxApiChild, SandboxApiService, SavedApiChild},
    backend::{self, pathset::ReadWritePathSet},
    path_access::PathRules,
};

/// What another run of the program needs to look after a sandbox that outlived the one before. From
/// [`SandboxChild::saved`](crate::SandboxChild::saved).
///
/// [Save](Self::save) it where no sandbox can read it, and until the sandbox has ended. Whoever has it can
/// ask the launcher for what the sandbox may. The real token of the account is not in it.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SavedSandbox {
    pub(crate) path_set: ReadWritePathSet,
    #[debug(skip)]
    pub(crate) path_rules: PathRules,
    /// What to delete once it has ended.
    pub(crate) leftovers: Vec<PathBuf>,
    #[debug(skip)]
    pub(crate) api: Option<SavedApiChild>,
    #[cfg(unix)]
    #[debug(skip)]
    pub(crate) relay: Option<backend::SavedRelay>,
    #[cfg(windows)]
    #[debug(skip)]
    pub(crate) windows: backend::SavedAppContainer,
}

/// What this program does for a sandbox that an earlier run started. Dropping it ends that, and the
/// sandbox runs on.
#[derive(Debug)]
pub struct ResumedSandbox {
    _helpers: backend::Helpers,
    _api: Option<SandboxApiChild>,
}

impl SavedSandbox {
    /// Writes it to `file`, which only the person running this program can open. Blocks.
    pub fn save(&self, file: &Path) -> Result<()> {
        // Who may open a file is decided when it is made.
        if let Err(err) = fs::remove_file(file)
            && err.kind() != ErrorKind::NotFound
        {
            return Err(err.into());
        }
        backend::create_private(file)?.write_all(&serde_json::to_vec(self)?)?;
        Ok(())
    }

    /// What [`save`](Self::save) wrote, if there is a `file`. Blocks.
    pub fn load(file: &Path) -> Result<Option<Self>> {
        match fs::read(file) {
            Ok(saved) => Ok(Some(serde_json::from_slice(&saved)?)),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err.into()),
        }
    }

    /// Does again what the program that started it did: serve its requests, and on Windows let the
    /// player drop files on it. Other [`LocalPrograms`](crate::LocalPrograms) stay closed, because
    /// anything can have their ports by now. On Linux, files that the player drops or chooses stay closed
    /// too.
    ///
    /// Only for one that still runs. Has to be called inside of a Tokio runtime.
    ///
    /// # Errors
    ///
    /// When nothing can reach the sandbox anymore, such as when its folder is gone on Linux and macOS.
    /// Then a game can't open links or join servers that ask who the player is.
    pub fn resume(&self, service: SandboxApiService) -> Result<ResumedSandbox> {
        let api = self
            .api
            .clone()
            .map(|api| service.resume(api))
            .transpose()?;
        let (handle, helpers) =
            backend::resume(self, api.as_ref().map(|api| api.get_address()))?;
        if let Some(api) = &api {
            api.set_sandbox_handle(SandboxHandle { imp: handle });
        }
        Ok(ResumedSandbox {
            _helpers: helpers,
            _api: api,
        })
    }

    /// The account it uses the service with, which the launcher has to be signed in to.
    pub fn account(&self) -> Option<Uuid> {
        self.api.as_ref().map(|api| api.account)
    }

    /// Ends it and everything it started at once, so it saves nothing. Also what closed its processes to
    /// us, which every program in a sandbox can. Blocks.
    ///
    /// `false` when you have to end its first process yourself: always on Linux and macOS, and on
    /// Windows without a [`helper_dir`](crate::SandboxCommand::helper_dir) or when somebody ended our
    /// helper in there.
    pub fn kill(&self) -> Result<bool> {
        #[cfg(windows)]
        return self.windows.kill();
        #[cfg(not(windows))]
        Ok(false)
    }

    /// Deletes what a sandbox leaves behind, and ends what it started and left running. That can take
    /// seconds, and blocks. Only for one whose first process has ended.
    ///
    /// # Errors
    ///
    /// On Windows when that process still runs. Then nothing happens to it.
    pub fn clean_up(&self) -> Result<()> {
        #[cfg(windows)]
        self.windows.end_all()?;
        remove(&self.leftovers);
        Ok(())
    }
}

pub(crate) fn remove(leftovers: &[PathBuf]) {
    #[cfg(all(target_os = "macos", feature = "os-sandbox"))]
    if let Some(temporary) = leftovers.first()
        && let Err(err) = backend::end_all(temporary)
    {
        tracing::warn!("unable to end what a sandbox started: {err:#}");
    }
    for path in leftovers {
        let removed = if path.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        if let Err(err) = removed
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("unable to delete {path:?} of a sandbox: {err}");
        }
    }
}
