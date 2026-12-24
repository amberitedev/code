//! What the App and Core do the same way with the backend's shares: an account calls with its
//! session, and a Core with its key calls the twins it has, acting for its owner.

mod held;

use rsfx::http::Bytes;
use rsfx::import;

use crate::sharing::backend::{Backend, BackendCallError};
use crate::sharing::versions::SharedVersion;

import!({
    BackendError, BackendRpcs, InstanceVersion, Share, ShareIcon
} from "@amberite/contracts/backend");

use backend_rpcs::{
    DeleteServerShare, DeleteSharedInstance, GetLatestShareVersion, GetShare,
    UpdateServerShare, UpdateShare,
};

pub use held::{Age, HeldShares};

/// Who calls the share RPCs: an account with its session, or a Core with its key, which acts for
/// its owner on RPCs of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Caller {
    Account,
    Core,
}

/// The backend as the host's credential, which picks the share RPCs it calls.
#[derive(Clone)]
pub struct ShareBackend {
    pub backend: Backend,
    pub caller: Caller,
}

/// A share as the caller reads it.
#[derive(Debug, Clone)]
pub struct ReadShare {
    /// The share itself, its `latest` left out: that is `version`. `None` for a Core, which reads
    /// only versions.
    pub share: Option<Share>,
    /// The newest ready version, or the one uploading before any is.
    pub version: Option<SharedVersion>,
}

/// Why the backend would not give a share.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Unavailable {
    /// The share is gone, has no such version, or belongs to another backend.
    #[error("The shared instance was deleted.")]
    Deleted,
    /// The caller was a member and no longer is.
    #[error("You no longer have access to the shared instance.")]
    AccessRevoked,
}

impl Unavailable {
    /// The one reading of a share call's failure: `NotFound` is [`Self::Deleted`], `NotMember`
    /// [`Self::AccessRevoked`], and every other failure is not about the share's availability.
    pub fn of(error: &BackendCallError) -> Option<Self> {
        match error.refused()? {
            BackendError::NotFound(_) => Some(Self::Deleted),
            BackendError::NotMember(_) => Some(Self::AccessRevoked),
            _ => None,
        }
    }
}

impl ReadShare {
    /// An answer of the backend's: `share` with the manifest of its latest version beside it,
    /// which is `have`'s when the backend left it out.
    pub fn of(
        mut share: Share,
        manifest: Option<&Bytes>,
        have: Option<&SharedVersion>,
    ) -> Result<Self, BackendCallError> {
        let version = share
            .latest
            .take()
            .map(|latest| read_version(latest, manifest, have))
            .transpose()?;
        Ok(Self {
            share: Some(share),
            version,
        })
    }

    /// The newest version members can install.
    pub fn ready(&self) -> Option<&SharedVersion> {
        self.version.as_ref().filter(|version| version.ready)
    }
}

fn read_version(
    version: InstanceVersion,
    manifest: Option<&Bytes>,
    have: Option<&SharedVersion>,
) -> Result<SharedVersion, BackendCallError> {
    let defect = |problem: String| BackendCallError::Defect(problem);
    if let Some(manifest) = manifest {
        return SharedVersion::read(version, manifest)
            .map_err(|error| defect(error.to_string()));
    }
    let mut have = have
        .filter(|have| have.version == version.version)
        .cloned()
        .ok_or_else(|| defect("it sent no manifest".into()))?;
    have.refresh(version);
    Ok(have)
}

impl ShareBackend {
    /// The share `id`. The manifest of `have` is not sent again when that is still the latest.
    pub async fn read(
        &self,
        id: &str,
        have: Option<&SharedVersion>,
    ) -> Result<ReadShare, BackendCallError> {
        let id = id.to_owned();
        match self.caller {
            Caller::Account => {
                let have_version = have.map(|version| version.version);
                let get = GetShare {
                    id,
                    have: have_version,
                };
                let (share, manifest) =
                    self.backend.exchange(get, None).await?;
                ReadShare::of(share, manifest.as_ref(), have)
            }
            Caller::Core => {
                let get = GetLatestShareVersion { id };
                let (version, manifest) =
                    self.backend.exchange(get, None).await?;
                Ok(ReadShare {
                    share: None,
                    version: Some(read_version(
                        version,
                        manifest.as_ref(),
                        have,
                    )?),
                })
            }
        }
    }

    /// The latest version's number, and whether it is ready. `None` for a share with none.
    pub async fn latest(
        &self,
        id: &str,
        have: i32,
    ) -> Result<Option<(i32, bool)>, BackendCallError> {
        let id = id.to_owned();
        let latest = match self.caller {
            Caller::Account => {
                let have = Some(have);
                self.backend.call(GetShare { id, have }).await?.latest
            }
            Caller::Core => {
                Some(self.backend.call(GetLatestShareVersion { id }).await?)
            }
        };
        Ok(latest.map(|version| (version.version, version.ready)))
    }

    /// Renames the share and changes its icon. `None` leaves either as it is.
    pub async fn update(
        &self,
        id: &str,
        name: Option<String>,
        icon: Option<ShareIcon>,
    ) -> Result<(), BackendCallError> {
        let id = id.to_owned();
        match self.caller {
            Caller::Account => {
                self.backend.call(UpdateShare { id, name, icon }).await
            }
            Caller::Core => {
                self.backend
                    .call(UpdateServerShare { id, name, icon })
                    .await
            }
        }
    }
}

/// Deletes the share. One already gone counts as deleted: `NotFound`, and `CoreRemoved` (the
/// Core was removed from its account, and its shares with it).
pub async fn delete_share(
    shares: &ShareBackend,
    share_id: &str,
) -> Result<(), BackendCallError> {
    let id = share_id.to_owned();
    let deleted = match shares.caller {
        Caller::Account => {
            shares.backend.call(DeleteSharedInstance { id }).await
        }
        Caller::Core => shares.backend.call(DeleteServerShare { id }).await,
    };
    match deleted {
        Err(error)
            if matches!(
                error.refused(),
                Some(BackendError::NotFound(_) | BackendError::CoreRemoved(_))
            ) =>
        {
            Ok(())
        }
        result => result,
    }
}
