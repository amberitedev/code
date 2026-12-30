//! `EngineRpcs`, the engine's contract in `@amberite/contracts/engine`, served by every host.
//! [`handlers`] registers every RPC; each part of the contract has its module here, which turns
//! the engine's own types into the contract's.

mod content;
mod feeds;
mod files;
mod installs;
mod instances;
mod java;
mod logs;
mod modrinth;
mod processes;
pub(crate) mod shared;
mod sharing;
mod store;
#[cfg(test)]
mod tests;
mod visible;
mod workflows;
mod worlds;

use std::sync::Arc;

pub(crate) use self::files::Uploads;
pub use self::shared::{
    loader, release_channel, to_engine_loader, to_engine_release_channel,
};
pub use self::worlds::instance_world;

use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder, RpcServerOptions};

use self::shared::{die, fail};

use crate::state::instances::adapters::sqlite::instance_rows;
use crate::{
    Engine, EngineRpcs, ErrorKind,
    access::{Access, Caller},
    engine_rpcs,
};

import!({
    Conflict, EngineError, EngineFailure, EngineFailureKind, Forbidden, InstanceNotFound,
    InvalidInput, InvalidPath, NotFound, NotForThisKind, SessionEnded, SharedInstanceUnavailable,
    SharedInstanceUnavailableReason,
} from "@amberite/contracts/engine");

/// Registers every engine RPC on `builder`, answering for `engine` to the callers `access` lets
/// in. The host adds its own middleware, builds the server and serves it.
///
/// A defect fails only its own call: with Effect's default, one buggy call would end the
/// connection, and every stream on it, such as a log or the instance events.
pub fn handlers(
    builder: RpcServerBuilder<EngineRpcs>,
    engine: Arc<Engine>,
    access: Arc<dyn Access>,
) -> RpcServerBuilder<EngineRpcs> {
    let builder = builder.options(RpcServerOptions {
        disable_fatal_defects: true,
        ..RpcServerOptions::default()
    });
    let rpc = Handlers { engine, access };
    let builder = instances::register(builder, &rpc);
    let builder = feeds::register(builder, &rpc);
    let builder = content::register(builder, &rpc);
    let builder = files::register(builder, &rpc);
    let builder = installs::register(builder, &rpc);
    let builder = sharing::register(builder, &rpc);
    let builder = worlds::register(builder, &rpc);
    let builder = logs::register(builder, &rpc);
    let builder = processes::register(builder, &rpc);
    let builder = java::register(builder, &rpc);
    let builder = store::register(builder, &rpc);
    let builder = workflows::register(builder, &rpc);
    modrinth::register(builder, &rpc)
}

/// What every handler holds. Each module adds its handlers as methods.
#[derive(Clone)]
struct Handlers {
    engine: Arc<Engine>,
    access: Arc<dyn Access>,
}

impl Handlers {
    async fn caller(&self, call: &RpcContext) -> Result<Caller, EngineError> {
        self.access.caller(call).await
    }

    /// The caller, allowed on `instance`.
    async fn instance(
        &self,
        call: &RpcContext,
        instance: &str,
    ) -> Result<Caller, EngineError> {
        let caller = self.caller(call).await?;
        self.access.require(&caller, Some(instance)).await?;
        Ok(caller)
    }

    /// As [`Self::instance`], for a call that fails with its own errors: every instance call
    /// declares the access errors, and an instance the caller may not see is not found.
    async fn on_instance<E>(
        &self,
        call: &RpcContext,
        instance: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden> + From<InstanceNotFound>,
    {
        self.instance(call, instance)
            .await
            .map_err(|error| instance_failure(error, instance))
    }

    /// As [`Self::on_instance`], and the instance exists: a host that lets a caller into any
    /// instance does not know which do.
    async fn on_existing_instance<E>(
        &self,
        call: &RpcContext,
        instance: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden> + From<InstanceNotFound>,
    {
        let caller = self.on_instance(call, instance).await?;
        let path =
            instance_rows::get_instance_path_by_id(instance, &self.engine.pool)
                .await
                .map_err(|error| die(format!("{error:#}")))?;
        if path.is_none() {
            return Err(fail(InstanceNotFound {
                instance_id: instance.to_owned(),
            }));
        }
        Ok(caller)
    }

    /// As [`Self::on_instance`], for a call only a player's instance does: a server answers
    /// `NotForThisKind`. `operation` is the call's tag.
    async fn on_played_instance<E>(
        &self,
        call: &RpcContext,
        instance: &str,
        operation: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded>
            + From<Forbidden>
            + From<InstanceNotFound>
            + From<NotForThisKind>,
    {
        self.on_kind(call, instance, operation, true).await
    }

    /// [`Self::on_played_instance`]'s other half: a player's instance answers `NotForThisKind`.
    async fn on_served_instance<E>(
        &self,
        call: &RpcContext,
        instance: &str,
        operation: &str,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded>
            + From<Forbidden>
            + From<InstanceNotFound>
            + From<NotForThisKind>,
    {
        self.on_kind(call, instance, operation, false).await
    }

    async fn on_kind<E>(
        &self,
        call: &RpcContext,
        instance: &str,
        operation: &str,
        played: bool,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded>
            + From<Forbidden>
            + From<InstanceNotFound>
            + From<NotForThisKind>,
    {
        let caller = self.on_instance(call, instance).await?;
        let kind = self
            .engine
            .kind_of(instance)
            .await
            .map_err(|error| die(format!("{error:#}")))?
            .ok_or_else(|| {
                fail(InstanceNotFound {
                    instance_id: instance.to_owned(),
                })
            })?;
        if self.engine.kinds.of(&kind).is_played() == played {
            return Ok(caller);
        }
        Err(fail(NotForThisKind {
            instance_id: instance.to_owned(),
            kind,
            operation: operation.to_owned(),
        }))
    }

    /// As [`Self::host`], for a call that fails with its own errors and belongs to no instance.
    async fn on_host<E>(&self, call: &RpcContext) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden>,
    {
        self.host(call).await.map_err(host_failure)
    }

    /// As [`Self::caller`], for a call that fails with its own errors.
    async fn on_caller<E>(
        &self,
        call: &RpcContext,
    ) -> Result<Caller, Failure<E>>
    where
        E: From<SessionEnded> + From<Forbidden>,
    {
        self.caller(call).await.map_err(host_failure)
    }

    /// The caller, allowed over the whole engine, such as its settings and Java.
    async fn host(&self, call: &RpcContext) -> Result<Caller, EngineError> {
        let caller = self.caller(call).await?;
        self.access.require(&caller, None).await?;
        Ok(caller)
    }
}

/// The host's refusal of a call, as the access errors a call declares.
fn host_failure<E>(error: EngineError) -> Failure<E>
where
    E: From<SessionEnded> + From<Forbidden>,
{
    match error {
        EngineError::SessionEnded(error) => fail(error),
        EngineError::Forbidden(error) => fail(error),
        error => die(format!("{error:?}")),
    }
}

/// [`host_failure`] for a call on `instance`, which the host cannot see: not found.
fn instance_failure<E>(error: EngineError, instance: &str) -> Failure<E>
where
    E: From<SessionEnded> + From<Forbidden> + From<InstanceNotFound>,
{
    match error {
        EngineError::NotFound(_) => fail(InstanceNotFound {
            instance_id: instance.to_owned(),
        }),
        error => host_failure(error),
    }
}

/// Adds unary handlers that are methods of [`Handlers`]: `async fn(&self, Payload, RpcContext)
/// -> Result<Success, E>`, where `E` is the RPC's error or its [`Failure`](rsfx::rpc::Failure).
macro_rules! unary {
    ($builder:expr, $rpc:expr, [$($method:ident),+ $(,)?]) => {{
        let builder = $builder;
        $(
            let builder = builder.handle({
                let rpc = $rpc.clone();
                move |payload, call| {
                    let rpc = rpc.clone();
                    async move { rpc.$method(payload, call).await.map_err(Into::into) }
                }
            });
        )+
        builder
    }};
}

/// Adds stream handlers that are methods of [`Handlers`]: `fn(&self, Payload, RpcContext) ->
/// impl Stream<Item = Result<Success, E>> + Send + 'static`, `E` as for [`unary`]. A stream ends
/// with the caller's session.
macro_rules! streams {
    ($builder:expr, $rpc:expr, [$($method:ident),+ $(,)?]) => {{
        let builder = $builder;
        $(
            let builder = builder.handle_stream({
                let rpc = $rpc.clone();
                move |payload, call: rsfx::rpc::RpcContext| {
                    let ended = rpc.access.clone().ended(&call);
                    let stream = futures::StreamExt::map(rpc.$method(payload, call), |item| {
                        item.map_err(Into::into)
                    });
                    $crate::rpc::until_ended(stream, ended)
                }
            });
        )+
        builder
    }};
}

use {streams, unary};

/// Ends `stream` once `ended` resolves, failing it with `SessionEnded` so the client signs in
/// again.
pub fn until_ended<T, E>(
    stream: impl futures::Stream<Item = Result<T, Failure<E>>> + Send + 'static,
    ended: futures::future::BoxFuture<'static, ()>,
) -> impl futures::Stream<Item = Result<T, Failure<E>>> + Send + 'static
where
    T: Send + 'static,
    E: From<SessionEnded> + Send + 'static,
{
    use futures::StreamExt as _;
    use std::sync::atomic::{AtomicBool, Ordering};
    // `TakeUntil::is_stopped` is also true once the stream ends by itself.
    let stopped = std::sync::Arc::new(AtomicBool::new(false));
    let stop = {
        let stopped = stopped.clone();
        async move {
            ended.await;
            stopped.store(true, Ordering::Relaxed);
        }
    };
    stream
        .map(Some)
        .take_until(stop)
        .chain(futures::stream::once(async move {
            stopped.load(Ordering::Relaxed).then(|| {
                Err(fail(SessionEnded {
                    message: "This session ended. Sign in again.".into(),
                }))
            })
        }))
        .filter_map(futures::future::ready)
}

/// The engine failed: its error as the contract's, classed as the UI shows it.
fn failed(error: crate::Error) -> EngineError {
    tracing::warn!("{error:?}");
    let message = format!("{error:#}");
    let unavailable = |reason| {
        SharedInstanceUnavailable {
            reason,
            message: message.clone(),
        }
        .into()
    };
    let kind = match crate::error_code(&error) {
        "shared_instance_deleted" => {
            return unavailable(SharedInstanceUnavailableReason::Deleted);
        }
        "shared_instance_access_revoked" => {
            return unavailable(SharedInstanceUnavailableReason::AccessRevoked);
        }
        "shared_instance_quarantined" => {
            return unavailable(SharedInstanceUnavailableReason::Quarantined);
        }
        _ => failure_kind(&error),
    };
    EngineFailure { kind, message }.into()
}

/// The engine failed in a host's own call: its error as the contract's.
pub fn failure(error: &crate::Error) -> EngineFailure {
    tracing::warn!("{error:?}");
    EngineFailure {
        kind: failure_kind(error),
        message: format!("{error:#}"),
    }
}

/// What went wrong, as the UI tells failures apart.
pub(crate) fn failure_kind(error: &crate::Error) -> EngineFailureKind {
    match crate::error_code(error) {
        "network_error" => EngineFailureKind::Network,
        "filesystem_error" => EngineFailureKind::Filesystem,
        "permission_denied" | "directory_move_permission_denied" => {
            EngineFailureKind::PermissionDenied
        }
        "java_error" => EngineFailureKind::Java,
        "archive_error" => EngineFailureKind::Archive,
        "parse_error" => EngineFailureKind::Parse,
        "path_error" => EngineFailureKind::Path,
        "database_error" => EngineFailureKind::Database,
        "metadata_error" => EngineFailureKind::Metadata,
        "launcher_error" => EngineFailureKind::Launcher,
        "hash_error" => EngineFailureKind::Hash,
        "not_logged_in" => EngineFailureKind::NotLoggedIn,
        "login_canceled" => EngineFailureKind::LoginCanceled,
        "minecraft_auth_no_profile" => EngineFailureKind::NoMinecraftProfile,
        "no_loader_version" => EngineFailureKind::NoLoaderVersion,
        "api_error" => EngineFailureKind::ModrinthApi,
        "shared_instances_api_error" => EngineFailureKind::SharingApi,
        "shared_instance_file_not_allowed" => {
            EngineFailureKind::ShareFileNotAllowed
        }
        "shared_instance_owner_behind" => EngineFailureKind::ShareOwnerBehind,
        "shared_instance_limit_reached" => EngineFailureKind::ShareLimitReached,
        "pool_too_large" => EngineFailureKind::ShareTooLarge,
        "pool_no_storage" => EngineFailureKind::NoStorage,
        "pool_push_in_flight" => EngineFailureKind::PushInFlight,
        "pool_push_unconfirmed" => EngineFailureKind::PushUnconfirmed,
        "pool_disk_full" | "directory_move_no_space" => {
            EngineFailureKind::DiskFull
        }
        "pool_egress_spent" => EngineFailureKind::EgressSpent,
        "pool_files_broken" => EngineFailureKind::FilesBroken,
        "pool_files_unavailable" => EngineFailureKind::FilesUnavailable,
        _ => EngineFailureKind::Internal,
    }
}

/// What an `InputError` says is wrong with what the caller sent, if `error` holds one. Upstream
/// also raises `InputError` for its own failures, so only a call whose every `InputError` is about
/// its input may call this invalid input.
fn input_reason(error: &crate::Error) -> Option<String> {
    crate::error_kinds(error)
        .any(|kind| matches!(kind, ErrorKind::InputError(_)))
        .then(|| {
            // Upstream's "invalid input: " tells the person reading the reason nothing.
            let reason = format!("{error:#}").replace("invalid input: ", "");
            let mut chars = reason.chars();
            chars
                .next()
                .map(|first| first.to_uppercase().chain(chars).collect())
                .unwrap_or(reason)
        })
}

/// A failure no caller can act on, which the call does not declare.
fn defect<E>(error: crate::Error) -> Failure<E> {
    tracing::warn!("{error:?}");
    Failure::die(format!("{error:#}"))
}

/// A caller's path stays inside the instance's folder. A leading `/` is the folder itself, as the
/// engine reads it.
fn inside_instance(path: &str) -> Result<&str, InvalidPath> {
    let relative = path.trim_start_matches('/');
    if relative.is_empty()
        || crate::state::content_store::validate_relative(relative).is_ok()
    {
        Ok(path)
    } else {
        Err(InvalidPath {
            path: path.to_owned(),
        })
    }
}
