//! What the App and Core do the same way with the backend's shares: an account calls with its
//! session, and a Core with its key calls the twins it has, acting for its owner.

use modrinth_content_management::icons::{IconBackground, IconConfig};
use rsfx::import;
use rsfx::schema::Uint8Array;

use crate::backend::{Backend, BackendCallError};

import!({
    BackendError, BackendRpcs, SharedIconBackground, SharedIconConfig
} from "@amberite/contracts/backend");

use backend_rpcs::{
    DeleteServerShare, DeleteSharedInstance, RemoveIcon, RemoveServerShareIcon,
    SetGeneratedIcon, SetIcon, SetServerShareGeneratedIcon, SetServerShareIcon,
};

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

/// What a share's icon becomes.
#[derive(Clone, Debug)]
pub enum Icon {
    /// An uploaded image's bytes.
    Image(Vec<u8>),
    /// An icon editor icon: only its settings, which members draw themselves.
    Generated(IconConfig),
    None,
}

/// Sets the share's icon. Only its owner may.
pub async fn set_icon(
    shares: &ShareBackend,
    share_id: &str,
    icon: Icon,
) -> Result<(), BackendCallError> {
    let (backend, id) = (&shares.backend, share_id.to_owned());
    match (icon, shares.caller) {
        (Icon::Image(image), Caller::Account) => {
            let image = Uint8Array(image);
            backend.call(SetIcon { id, image }).await
        }
        (Icon::Image(image), Caller::Core) => {
            let image = Uint8Array(image);
            backend.call(SetServerShareIcon { id, image }).await
        }
        (Icon::Generated(config), Caller::Account) => {
            let icon = shared_icon(&config);
            backend.call(SetGeneratedIcon { id, icon }).await
        }
        (Icon::Generated(config), Caller::Core) => {
            let icon = shared_icon(&config);
            backend.call(SetServerShareGeneratedIcon { id, icon }).await
        }
        (Icon::None, Caller::Account) => backend.call(RemoveIcon { id }).await,
        (Icon::None, Caller::Core) => {
            backend.call(RemoveServerShareIcon { id }).await
        }
    }
}

/// An icon editor icon as the backend keeps it.
pub fn shared_icon(config: &IconConfig) -> SharedIconConfig {
    SharedIconConfig {
        background: match &config.background {
            IconBackground::Color { value } => SharedIconBackground::Color {
                value: value.clone(),
            },
            IconBackground::LinearTopDownGradient {
                top_color,
                bottom_color,
            } => SharedIconBackground::LinearTopDownGradient {
                top_color: top_color.clone(),
                bottom_color: bottom_color.clone(),
            },
        },
        symbol: config.symbol.clone(),
    }
}

/// An icon editor icon the backend keeps, as the App draws it.
pub fn icon_config(icon: SharedIconConfig) -> IconConfig {
    IconConfig {
        background: match icon.background {
            SharedIconBackground::Color { value } => {
                IconBackground::Color { value }
            }
            SharedIconBackground::LinearTopDownGradient {
                top_color,
                bottom_color,
            } => IconBackground::LinearTopDownGradient {
                top_color,
                bottom_color,
            },
        },
        symbol: icon.symbol,
    }
}
