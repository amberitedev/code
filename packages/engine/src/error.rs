//! Theseus error type
use crate::instances::files::FilesError;
use crate::instances::worlds::WorldsError;
use crate::server_list::ServerListError;
use ::instances::{
    ContentProblem, InstanceError, ModLoader, RecordError,
    content::{ContentError, ProjectTypeError},
    content_store::StoreError,
    icons::IconError,
    io::IOError,
    paths::PathError,
};
use copal_install::InstallError;
use copal_install::download::DownloadError;
use data_url::DataUrlError;
use hickory_resolver::net::NetError;
use rsfx::Never;
use rsfx::http_api::ClientError;
use serde::{Deserialize, Serialize};
use sqlx::migrate::MigrateError;
use std::path::StripPrefixError;
use std::time::Duration;
use zip::result::ZipError;

#[derive(Serialize, Deserialize, Debug, thiserror::Error)]
#[error("{}", self.message())]
pub struct LabrinthError {
    pub error: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
}

impl LabrinthError {
    /// Prefers the most specific validation detail over the generic description.
    fn message(&self) -> &str {
        self.details
            .as_ref()
            .and_then(serde_json::Value::as_array)
            .and_then(|details| {
                details
                    .iter()
                    .rev()
                    .filter_map(serde_json::Value::as_str)
                    .find(|message| !message.trim().is_empty())
            })
            .unwrap_or(&self.description)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SharedInstanceUnavailableReason {
    Deleted,
    AccessRevoked,
    Quarantined,
}

impl std::fmt::Display for SharedInstanceUnavailableReason {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Deleted => write!(fmt, "deleted"),
            Self::AccessRevoked => write!(fmt, "access_revoked"),
            Self::Quarantined => write!(fmt, "quarantined"),
        }
    }
}

#[derive(thiserror::Error, Debug)]
pub enum ErrorKind {
    #[error("pack sync inputs changed during preparation")]
    PackSyncChanged,

    #[error("filesystem error: {0}")]
    FSError(String),

    #[error("serialization error (INI): {0}")]
    INIError(#[from] serde_ini::de::Error),

    #[error("serialization error (JSON): {0}")]
    JSONError(#[from] serde_json::Error),

    #[error("serialization error (NBT): {0}")]
    NBTError(#[from] quartz_nbt::io::NbtIoError),

    #[error("NBT data structure error: {0}")]
    NBTReprError(#[from] quartz_nbt::NbtReprError),

    #[error("error parsing UUID: {0}")]
    UUIDError(#[from] uuid::Error),

    #[error("error parsing URL: {0}")]
    URLError(#[from] url::ParseError),

    #[error("unable to read {0} from any source")]
    NoValueFor(String),

    #[error("metadata error: {0}")]
    MetadataError(#[from] anyhow::Error),

    #[error("I/O error: {0}")]
    IOError(#[from] ::instances::io::IOError),

    #[error("I/O (std) error: {0}")]
    StdIOError(#[from] std::io::Error),

    #[error("launcher error: {0}")]
    LauncherError(String),

    #[error("error fetching URL: {0}")]
    FetchError(#[from] reqwest::Error),

    #[error("too many API errors, try again in {0} minutes")]
    ApiIsDownError(u32),

    #[error("too many requests, retry in {}", format_duration(*.retry_in))]
    RateLimited { retry_in: Duration },

    #[error("websocket closed before {0} could be received")]
    WSClosedError(String),

    #[error("incorrect SHA1 hash for download: {0} != {1}")]
    HashError(String, String),

    #[error("regex error: {0}")]
    RegexError(#[from] regex::Error),

    #[error("paths stored in the database need to be valid UTF-8: {0}")]
    UTFError(std::path::PathBuf),

    #[error("invalid input: {0}")]
    InputError(String),

    #[error("shared instance unavailable: {0}")]
    SharedInstanceUnavailable(SharedInstanceUnavailableReason),

    #[error("shared instances api request failed")]
    SharedInstancesApiError,

    #[error("you are not allowed to share {0}")]
    SharedInstanceFileNotAllowed(String),

    #[error(
        "No storage is available for shared files right now. Try again later."
    )]
    PoolNoStorage,

    #[error(
        "Another push of this instance is still uploading. Try again when it finishes."
    )]
    PoolPushInFlight,

    #[error(
        "Nothing changed since the latest version, so there is nothing to push."
    )]
    PoolPushUnchanged,

    #[error("{0}")]
    PoolTooLarge(String),

    #[error("The Core storing these files is full. Try again later.")]
    PoolDiskFull,

    #[error(
        "The Core storing these files has used up today's transfer allowance. Try again tomorrow."
    )]
    PoolEgressSpent,

    #[error(
        "The files were uploaded but the Core has not confirmed them yet. Push again in a minute."
    )]
    PoolPushUnconfirmed,

    #[error("The shared files are broken. Ask the owner to push again.")]
    PoolFilesBroken,

    #[error("The shared files are not available right now. Try again later.")]
    PoolFilesUnavailable,

    #[error(
        "a newer version of this shared instance was pushed from another Modrinth App installation"
    )]
    SharedInstanceOwnerBehind,

    #[error(
        "you have reached the maximum number of shared instances you can own"
    )]
    SharedInstanceLimitReached,

    #[error(
        "an install on this instance is paused; resume or cancel it in downloads"
    )]
    InstallPaused,

    #[error("the instance is running; stop it first")]
    InstanceRunning,

    #[error("join handle error: {0}")]
    JoinError(#[from] tokio::task::JoinError),

    #[error("recv error: {0}")]
    RecvError(#[from] tokio::sync::oneshot::error::RecvError),

    #[error("error acquiring semaphore: {0}")]
    AcquireError(#[from] tokio::sync::AcquireError),

    #[error("instance {0} is not managed by the app")]
    UnmanagedInstanceError(String),

    #[error("not logged in")]
    NotLoggedIn,

    #[error("error parsing date: {0}")]
    ChronoParseError(#[from] chrono::ParseError),

    #[error("loading error: {0}")]
    LoadingError(#[from] crate::feeds::LoadingError),

    #[error("zip error: {0}")]
    ZipError(#[from] ZipError),

    #[error("error stripping prefix: {0}")]
    StripPrefixError(#[from] std::path::StripPrefixError),

    #[error("error interacting with database: {0}")]
    Sqlx(#[from] sqlx::Error),

    #[error("error with saved answers: {0}")]
    Persistence(#[from] rsfx::persistence::PersistenceError),

    #[error("error while applying migrations: {0}")]
    SqlxMigrate(#[from] sqlx::migrate::MigrateError),

    #[error("error resolving DNS: {0}")]
    DNSError(#[from] NetError),

    #[error("an online profile for {user_name} is not available")]
    OnlineMinecraftProfileUnavailable { user_name: String },

    #[error("invalid data URL: {0}")]
    InvalidDataUrl(#[from] DataUrlError),

    #[error("invalid data URL: {0}")]
    InvalidDataUrlBase64(#[from] data_url::forgiving_base64::InvalidBase64),

    #[error("invalid PNG")]
    InvalidPng,

    #[error("invalid PNG: {0}")]
    PngDecodingError(#[from] png::DecodingError),

    #[error("PNG encoding error: {0}")]
    PngEncodingError(#[from] png::EncodingError),

    #[error(
        "a skin texture must have a dimension of either 64x64 or 64x32 pixels"
    )]
    InvalidSkinTexture,

    #[error("deserialization error: {0}")]
    DeserializationError(#[from] serde::de::value::Error),

    #[error("login canceled")]
    LoginCanceled,

    #[error("no loader version selected for {}", .loader.as_str())]
    NoLoaderVersion { loader: ModLoader },

    #[error("failed to fetch player profile")]
    NoMinecraftProfile,

    #[error("moving app directory")]
    DirectoryMoveFailed,

    #[error(
        "not enough space: the destination needs at least {required} bytes plus working space for the app-directory move"
    )]
    NotEnoughSpace { required: u64 },

    #[error("{0}")]
    InvalidPack(InvalidPack),
}

#[derive(Debug, derive_more::Display)]
pub enum InvalidPack {
    #[display("only resource packs and data packs can be synced")]
    UnsupportedType,
    #[display("data pack syncing is currently disabled")]
    DataPacksDisabled,
    #[display("invalid pack file path")]
    InvalidPath,
    #[display("the pack is not registered")]
    NotRegistered,
    #[display("the pack's compatibility could not be verified")]
    UnverifiedCompatibility,
    #[display("choose a valid pack zip file")]
    NotZip,
    #[display("choose a pack zip containing pack.mcmeta")]
    MissingMetadata,
    #[display("the pack metadata is too large")]
    MetadataTooLarge,
    #[display("this file is not a pack of the selected type")]
    WrongType,
}

fn format_duration(duration: Duration) -> String {
    let seconds = duration
        .as_secs()
        .saturating_add(u64::from(duration.subsec_nanos() > 0));
    let plural = |unit: u64| if unit == 1 { "" } else { "s" };

    if seconds <= 59 {
        return format!("{seconds} second{}", plural(seconds));
    }

    let minutes = seconds / 60;
    let rem_seconds = seconds % 60;

    if rem_seconds == 0 {
        return format!("{minutes} minutes");
    }

    format!(
        "{minutes} minute{} and {rem_seconds} second{}",
        plural(minutes),
        plural(rem_seconds)
    )
}

pub type Error = anyhow::Error;

impl ErrorKind {
    // Each variant also goes in the list of `every_error_kind_has_a_real_error_code`.
    fn code(&self) -> &'static str {
        match self {
            Self::SharedInstanceUnavailable(reason) => match reason {
                SharedInstanceUnavailableReason::Deleted => {
                    "shared_instance_deleted"
                }
                SharedInstanceUnavailableReason::AccessRevoked => {
                    "shared_instance_access_revoked"
                }
                SharedInstanceUnavailableReason::Quarantined => {
                    "shared_instance_quarantined"
                }
            },
            Self::SharedInstancesApiError => "shared_instances_api_error",
            Self::SharedInstanceFileNotAllowed(_) => {
                "shared_instance_file_not_allowed"
            }
            Self::PoolNoStorage => "pool_no_storage",
            Self::PoolPushInFlight => "pool_push_in_flight",
            Self::PoolPushUnchanged => "pool_push_unchanged",
            Self::PoolTooLarge(_) => "pool_too_large",
            Self::PoolDiskFull => "pool_disk_full",
            Self::PoolEgressSpent => "pool_egress_spent",
            Self::PoolPushUnconfirmed => "pool_push_unconfirmed",
            Self::PoolFilesBroken => "pool_files_broken",
            Self::PoolFilesUnavailable => "pool_files_unavailable",
            Self::SharedInstanceOwnerBehind => "shared_instance_owner_behind",
            Self::SharedInstanceLimitReached => "shared_instance_limit_reached",
            Self::InstallPaused => "install_paused",
            Self::InstanceRunning => "already_running",
            Self::HashError(_, _) => "hash_error",
            Self::LoginCanceled => "login_canceled",
            Self::NotLoggedIn => "not_logged_in",
            Self::NoLoaderVersion { .. } => "no_loader_version",
            Self::NoMinecraftProfile => "minecraft_auth_no_profile",
            Self::LauncherError(_) => "launcher_error",
            Self::NoValueFor(_) | Self::MetadataError(_) => "metadata_error",
            Self::FetchError(_)
            | Self::ApiIsDownError(_)
            | Self::WSClosedError(_)
            | Self::DNSError(_)
            | Self::RateLimited { .. } => "network_error",
            Self::ZipError(_) => "archive_error",
            Self::DeserializationError(_) | Self::StripPrefixError(_) => {
                "path_error"
            }
            Self::FSError(_)
            | Self::IOError(_)
            | Self::StdIOError(_)
            | Self::UTFError(_) => "filesystem_error",
            Self::INIError(_) | Self::JSONError(_) => "parse_error",
            Self::Sqlx(_) | Self::SqlxMigrate(_) => "database_error",
            _ => "internal_error",
        }
    }
}

/// Every kind in `error`. `downcast_ref` stops at the outermost one, and finds none of the host's
/// inside our own errors.
pub fn error_kinds(error: &Error) -> impl Iterator<Item = &ErrorKind> {
    [error, host_error(error)].into_iter().flat_map(|error| {
        error
            .downcast_ref::<ErrorKind>()
            .into_iter()
            .chain(error.chain().filter_map(|cause| cause.downcast_ref()))
    })
}

/// The host's own failure that a server list error carries, or else `error`. Such an error is
/// transparent, so neither `downcast_ref` nor `chain` finds what is inside it.
fn host_error(error: &Error) -> &Error {
    match server_list_error(error) {
        Some(ServerListError::Host(inner)) => host_error(inner),
        _ => error,
    }
}

fn server_list_error(error: &Error) -> Option<&ServerListError> {
    match error.downcast_ref() {
        Some(WorldsError::Servers(error)) => Some(error),
        _ => error.downcast_ref(),
    }
}

fn store_error<'a>(
    error: &'a (dyn std::error::Error + 'static),
) -> Option<&'a StoreError> {
    match (error.downcast_ref(), error.downcast_ref()) {
        (Some(InstanceError::Store(error)), _)
        | (_, Some(ContentError::Store(error))) => Some(error),
        _ => error.downcast_ref(),
    }
}

fn project_type_error<'a>(
    error: &'a (dyn std::error::Error + 'static),
) -> Option<&'a ProjectTypeError> {
    match error.downcast_ref() {
        Some(ContentError::ProjectType(error)) => Some(error),
        _ => error.downcast_ref(),
    }
}

/// What the caller of a content call can act on, when `error` is that.
pub(crate) fn content_problem(error: &Error) -> Option<ContentProblem> {
    match (error.downcast_ref(), error.downcast_ref()) {
        (Some(ContentError::Problem(problem)), _)
        | (_, Some(InstanceError::Content(problem))) => Some(*problem),
        _ => error.downcast_ref().copied(),
    }
}

/// Every error of the disk in `error`, outermost first.
pub(crate) fn disk_errors(
    error: &Error,
) -> impl Iterator<Item = &std::io::Error> {
    [error, host_error(error)]
        .into_iter()
        .flat_map(Error::chain)
        .filter_map(|cause| match cause.downcast_ref() {
            Some(copal_run::JavaError::Io(io)) => Some(io),
            _ => cause
                .downcast_ref::<std::io::Error>()
                .or_else(|| file_error(cause)),
        })
}

pub fn error_code(error: &Error) -> &'static str {
    let error = if error.is::<ErrorKind>() {
        error
    } else {
        host_error(error)
    };
    let servers = server_list_error(error);
    let permission_denied = disk_errors(error)
        .any(|error| error.kind() == std::io::ErrorKind::PermissionDenied);

    if error_kinds(error)
        .any(|kind| matches!(kind, ErrorKind::DirectoryMoveFailed))
    {
        if error_kinds(error)
            .any(|kind| matches!(kind, ErrorKind::NotEnoughSpace { .. }))
        {
            "directory_move_no_space"
        } else if permission_denied {
            "directory_move_permission_denied"
        } else {
            "directory_move_failed"
        }
    } else if permission_denied {
        "permission_denied"
    } else if let Some(kind) = error.downcast_ref::<ErrorKind>() {
        kind.code()
    } else if let Some(error) = error.downcast_ref::<ClientError<Never>>() {
        match error {
            ClientError::Transport(_) => "network_error",
            _ => "api_error",
        }
    } else if error.is::<LabrinthError>() {
        "api_error"
    } else if error.is::<reqwest::Error>() || error.is::<NetError>() {
        "network_error"
    } else if let Some(error) = error.downcast_ref::<copal_run::JavaError>() {
        match error {
            copal_run::JavaError::Download(_) => "network_error",
            copal_run::JavaError::Io(_) => "filesystem_error",
            _ => "java_error",
        }
    } else if let Some(error) = error.downcast_ref::<InstallError>() {
        install_error_code(error)
    } else if let Some(error) = error.downcast_ref::<RecordError>() {
        record_error_code(error)
    } else if let Some(WorldsError::Records(error)) = error.downcast_ref() {
        record_error_code(error)
    } else if let Some(InstanceError::Records(error)) = error.downcast_ref() {
        record_error_code(error)
    } else if let Some(FilesError::Records(error)) = error.downcast_ref() {
        record_error_code(error)
    } else if let Some(ContentError::Records(error)) = error.downcast_ref() {
        record_error_code(error)
    } else if let Some(StoreError::Records(error)) =
        error.chain().find_map(store_error)
    {
        record_error_code(error)
    } else if error.chain().any(|cause| file_error(cause).is_some())
        || matches!(error.downcast_ref(), Some(IconError::Files(_)))
        || matches!(error.downcast_ref(), Some(ContentError::Transaction(_)))
    {
        "filesystem_error"
    } else if let Some(error) = servers {
        match error {
            ServerListError::Files(_) => "filesystem_error",
            ServerListError::Damaged(_) => "parse_error",
            _ => "internal_error",
        }
    } else if error.is::<ZipError>()
        || matches!(error.downcast_ref(), Some(ContentError::Archive(_)))
        || matches!(
            error.chain().find_map(project_type_error),
            Some(ProjectTypeError::Archive(_))
        )
    {
        "archive_error"
    } else if error.is::<serde::de::value::Error>()
        || error.is::<StripPrefixError>()
    {
        "path_error"
    } else if error.is::<IOError>() || error.is::<std::io::Error>() {
        "filesystem_error"
    } else if error.is::<serde_ini::de::Error>()
        || error.is::<serde_json::Error>()
    {
        "parse_error"
    } else if error.is::<sqlx::Error>()
        || error.is::<MigrateError>()
        || error.is::<rsfx::sql::SqlError>()
        || error.is::<rsfx::sql_sqlite::sqlite_migrator::MigratorError>()
    {
        "database_error"
    } else {
        "internal_error"
    }
}

/// The disk's own error in one of ours, whose message is that error's.
fn file_error<'a>(
    error: &'a (dyn std::error::Error + 'static),
) -> Option<&'a std::io::Error> {
    let store = store_error(error);
    if let (Some(FilesError::Io(io)), _) | (_, Some(StoreError::Io(io))) =
        (error.downcast_ref(), store)
    {
        return Some(io);
    }
    if let Some(ProjectTypeError::Io(io)) = project_type_error(error) {
        return Some(io);
    }
    let path = match (
        error.downcast_ref(),
        store,
        error.downcast_ref(),
        error.downcast_ref(),
    ) {
        (Some(FilesError::Path(path)), ..)
        | (_, Some(StoreError::Path(path)), ..)
        | (_, _, Some(InstanceError::Path(path)), _)
        | (.., Some(ContentError::Path(path))) => Some(path),
        _ => error.downcast_ref(),
    };
    if let Some(PathError::Io(io)) = path {
        return Some(io);
    }
    let file = match (error.downcast_ref(), error.downcast_ref()) {
        (Some(InstanceError::Files(file)), _)
        | (_, Some(ContentError::Files(file))) => file,
        _ => error.downcast_ref()?,
    };
    match file {
        IOError::IOPathError { source: io, .. } | IOError::IOError(io) => {
            Some(io)
        }
    }
}

fn record_error_code(error: &RecordError) -> &'static str {
    match error {
        RecordError::Database(_) => "database_error",
        RecordError::Json(_) => "parse_error",
        _ => "internal_error",
    }
}

fn install_error_code(error: &InstallError) -> &'static str {
    match error {
        InstallError::Download(DownloadError::NoAnswer { .. }) => {
            "network_error"
        }
        InstallError::Download(DownloadError::WrongHash { .. }) => "hash_error",
        InstallError::Download(
            DownloadError::DiskFull(_) | DownloadError::Disk { .. },
        ) => "filesystem_error",
        InstallError::ServerProfile { source, .. } => {
            install_error_code(source)
        }
        InstallError::Json { .. } | InstallError::Answer { .. } => {
            "parse_error"
        }
        _ => "launcher_error",
    }
}

pub type Result<T> = core::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use shared::ErrorCode;

    use super::*;

    /// The hosts read these as `shared::ErrorCode`, where a string it does not know is `Unknown`.
    #[test]
    fn every_error_kind_has_a_real_error_code() {
        let kinds = [
            ErrorKind::SharedInstanceUnavailable(
                SharedInstanceUnavailableReason::Deleted,
            ),
            ErrorKind::SharedInstanceUnavailable(
                SharedInstanceUnavailableReason::AccessRevoked,
            ),
            ErrorKind::SharedInstanceUnavailable(
                SharedInstanceUnavailableReason::Quarantined,
            ),
            ErrorKind::SharedInstancesApiError,
            ErrorKind::SharedInstanceFileNotAllowed(String::new()),
            ErrorKind::PoolNoStorage,
            ErrorKind::PoolPushInFlight,
            ErrorKind::PoolPushUnchanged,
            ErrorKind::PoolTooLarge(String::new()),
            ErrorKind::PoolDiskFull,
            ErrorKind::PoolEgressSpent,
            ErrorKind::PoolPushUnconfirmed,
            ErrorKind::PoolFilesBroken,
            ErrorKind::PoolFilesUnavailable,
            ErrorKind::SharedInstanceOwnerBehind,
            ErrorKind::SharedInstanceLimitReached,
            ErrorKind::InstallPaused,
            ErrorKind::InstanceRunning,
            ErrorKind::HashError(String::new(), String::new()),
            ErrorKind::LoginCanceled,
            ErrorKind::NotLoggedIn,
            ErrorKind::NoLoaderVersion {
                loader: ModLoader::Fabric,
            },
            ErrorKind::NoMinecraftProfile,
            ErrorKind::LauncherError(String::new()),
            ErrorKind::NoValueFor(String::new()),
            ErrorKind::ApiIsDownError(1),
            ErrorKind::ZipError(ZipError::FileNotFound),
            ErrorKind::DeserializationError(serde::de::Error::custom("")),
            ErrorKind::FSError(String::new()),
            ErrorKind::JSONError(
                serde_json::from_str::<u8>("").expect_err("not a number"),
            ),
            ErrorKind::Sqlx(sqlx::Error::RowNotFound),
            // Every other kind.
            ErrorKind::PackSyncChanged,
        ];
        let denied =
            || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let errors = kinds.into_iter().map(Error::new).chain([
            Error::new(ErrorKind::NotEnoughSpace { required: 1 })
                .context(ErrorKind::DirectoryMoveFailed),
            Error::new(copal_run::JavaError::NoJava(99)),
            Error::new(denied()).context(ErrorKind::DirectoryMoveFailed),
            Error::new(ErrorKind::DirectoryMoveFailed),
            Error::new(denied()),
            Error::new(LabrinthError {
                error: String::new(),
                description: String::new(),
                details: None,
                status: None,
                method: None,
                url: None,
                route: None,
            }),
            Error::msg("anything else"),
        ]);
        for error in errors {
            let code = error_code(&error);
            let parsed: ErrorCode =
                serde_json::from_value(code.into()).expect("a string");
            assert_ne!(parsed, ErrorCode::Unknown, "{code} ({error:#})");
        }
    }

    /// Our own errors hide what the host failed with, and a caller still needs it.
    #[test]
    fn the_hosts_failure_is_found_inside_our_own_errors() {
        let offline = || Error::new(ErrorKind::ApiIsDownError(1));
        for error in [
            Error::new(ServerListError::Host(offline())),
            Error::new(WorldsError::Servers(ServerListError::Host(offline())))
                .context("adding a server"),
        ] {
            assert_eq!(error_code(&error), "network_error", "{error:?}");
            assert!(
                error_kinds(&error)
                    .any(|kind| matches!(kind, ErrorKind::ApiIsDownError(_)))
            );
        }
        let paused = Error::new(ServerListError::Host(offline()))
            .context(ErrorKind::InstallPaused);
        assert_eq!(error_code(&paused), "install_paused");
    }

    #[test]
    fn a_denied_file_is_found_inside_our_own_errors() {
        let denied =
            || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        for error in [
            Error::new(copal_run::JavaError::Io(denied())).context("Java 21"),
            Error::new(ContentError::ProjectType(denied().into())),
        ] {
            assert_eq!(error_code(&error), "permission_denied", "{error:?}");
        }
    }
}
