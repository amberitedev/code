//! A server's backups: the list and its options, creating, renaming, restoring and deleting
//! them, and their operations.
//!
//! Core has [`SLOTS`] backup slots per server, split between scheduled and manual backups; the
//! schedule's `keep` is the scheduled share.
//!
//! Restoring and deleting need a fresh ticket, and so does keeping fewer scheduled backups than
//! there are, which deletes the oldest.

use std::collections::HashMap;

use futures::{Stream, StreamExt, future};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, CoreState, busy, checked, die, fail, streams, unary};
use crate::{
    CoreRpcs,
    access::{Caller, activity, at},
    backups::{
        self, SLOTS,
        records::{self, Kind, OpKind, OpState, State as RowState},
    },
    core_rpcs::{
        AckOperation, AckOperationError, CancelOperation, CancelOperationError,
        CreateBackup, CreateBackupError, CreateBackupSuccess, DeleteBackups,
        DeleteBackupsError, RenameBackup, RenameBackupError, RestoreBackup,
        RestoreBackupError, RetryBackup, RetryBackupError, SetBackupOptions,
        SetBackupOptionsError, WatchBackups, WatchBackupsError,
    },
};

rsfx::import!({ NotFound } from "@amberite/contracts/engine");
rsfx::import!({
    Action, ActiveOperation, Backup, BackupOperation, BackupOptions, BackupOptionsChange,
    BackupSlotsFull, BackupStatus, BackupUser, BackupsQueue, InvalidBackupOptions, InvalidName,
    NoRoomForBackup, OperationState, OperationType, ServerBusy, ServerState
} from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    let builder = unary!(
        builder,
        core,
        [
            create_backup,
            set_backup_options,
            delete_backups,
            rename_backup,
            restore_backup,
            retry_backup,
            ack_operation,
            cancel_operation,
        ]
    );
    streams!(builder, core, [watch_backups])
}

/// A backup's name as given, trimmed: 1 to 64 characters.
fn backup_name<E: From<InvalidName>>(name: &str) -> Result<&str, Failure<E>> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(fail(InvalidName {}));
    }
    Ok(name)
}

fn missing<E: From<NotFound>>(message: impl Into<String>) -> Failure<E> {
    fail(NotFound {
        message: message.into(),
    })
}

fn in_use<E: From<ServerBusy>>(server: &str) -> Failure<E> {
    fail(ServerBusy {
        server_id: server.to_owned(),
        state: ServerState::BackingUp,
    })
}

fn invalid_options<E: From<InvalidBackupOptions>>(
    detail: impl Into<String>,
) -> Failure<E> {
    fail(InvalidBackupOptions {
        detail: detail.into(),
    })
}

/// Who started each operation, by user id, as the last ticket for them named them.
async fn users(
    state: &CoreState,
    operations: &[records::Operation],
) -> sqlx::Result<HashMap<String, BackupUser>> {
    let mut users = HashMap::new();
    for user_id in operations.iter().filter_map(|op| op.user_id.as_ref()) {
        if users.contains_key(user_id) {
            continue;
        }
        let row: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT name, avatar_url FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_optional(&state.db)
                .await?;
        let (username, avatar_url) =
            row.unwrap_or_else(|| (user_id.clone(), None));
        users.insert(
            user_id.clone(),
            BackupUser {
                id: user_id.clone(),
                username,
                avatar_url,
            },
        );
    }
    Ok(users)
}

fn operation_type(kind: OpKind) -> OperationType {
    match kind {
        OpKind::Create => OperationType::Create,
        OpKind::Restore => OperationType::Restore,
    }
}

fn operation_state(state: OpState) -> OperationState {
    match state {
        OpState::Queued => OperationState::Pending,
        OpState::Running => OperationState::Ongoing,
        OpState::Done => OperationState::Completed,
        OpState::Failed => OperationState::Failed,
        OpState::Cancelled => OperationState::Cancelled,
    }
}

fn active(op: &records::Operation) -> bool {
    matches!(op.state, OpState::Queued | OpState::Running)
}

/// The server's backups, options and queue as the backups page shows them.
async fn queue(state: &CoreState, id: &str) -> Result<BackupsQueue, String> {
    let fail = |error: &dyn std::fmt::Display| format!("{error:#}");
    let schedule = records::schedule(&state.db, id)
        .await
        .map_err(|e| fail(&e))?;
    let next = state
        .backups
        .next_scheduled(id)
        .await
        .map_err(|e| fail(&e))?;
    let operations = records::operations(&state.db, id)
        .await
        .map_err(|e| fail(&e))?;
    let users = users(state, &operations).await.map_err(|e| fail(&e))?;
    let user = |op: &records::Operation| {
        op.user_id
            .as_ref()
            .and_then(|user| users.get(user))
            .cloned()
    };
    let interval = i64::from(schedule.interval_hours) * 3600;
    let mut slotted = 0u32;
    let rows = records::backups(&state.db, id)
        .await
        .map_err(|e| fail(&e))?;
    let live = |backup: &records::Backup| backup.state != RowState::Failed;
    let mut sizes = HashMap::new();
    for backup in &rows {
        if backup.state == RowState::Done
            && let Ok(file) =
                tokio::fs::metadata(state.backups.file(id, &backup.id)).await
        {
            sizes.insert(backup.id.clone(), file.len());
        }
    }
    let manual_count = rows
        .iter()
        .filter(|backup| backup.kind == Kind::Manual && live(backup))
        .count();
    let mut backups: Vec<Backup> = rows
        .into_iter()
        .map(|backup| {
            let rotates_at = match next {
                Some(next)
                    if backup.kind == Kind::Scheduled && live(&backup) =>
                {
                    let after = i64::from(
                        schedule.keep.saturating_sub(1).saturating_sub(slotted),
                    );
                    slotted += 1;
                    Some(at(next + after * interval).into())
                }
                _ => None,
            };
            // Listed oldest first; a backup's history reads newest first.
            let history = operations
                .iter()
                .rev()
                .filter(|op| op.backup_id == backup.id)
                .map(|op| BackupOperation {
                    operation_type: operation_type(op.kind),
                    operation_id: op.id,
                    state: operation_state(op.state),
                    scheduled_for: at(op.queued_at).into(),
                    started_at: op.started_at.map(|t| at(t).into()),
                    completed_at: op.ended_at.map(|t| at(t).into()),
                    error: op.error.clone(),
                    should_prompt: !active(op) && !op.acked,
                    user: user(op),
                })
                .collect();
            Backup {
                size: sizes.remove(&backup.id),
                id: backup.id,
                name: backup.name,
                created_at: at(backup.created_at).into(),
                status: match backup.state {
                    RowState::Queued => BackupStatus::Pending,
                    RowState::Running => BackupStatus::InProgress,
                    RowState::Done => BackupStatus::Done,
                    RowState::Failed => BackupStatus::Error,
                },
                automated: backup.kind != Kind::Manual,
                rotates_at,
                history,
            }
        })
        .collect();
    backups.reverse();
    let active_operations = operations
        .iter()
        .filter(|op| active(op))
        .map(|op| ActiveOperation {
            backup_id: op.backup_id.clone(),
            operation_type: operation_type(op.kind),
            operation_id: op.id,
            scheduled_for: at(op.queued_at).into(),
            started_at: op.started_at.map(|t| at(t).into()),
            progress: state.backups.progress(op.id),
            user: user(op),
        })
        .collect();
    Ok(BackupsQueue {
        active_operations,
        options: BackupOptions {
            split_automatic: schedule.keep,
            split_manual: SLOTS - schedule.keep,
            limit: SLOTS,
            interval: schedule.interval_hours,
        },
        next_auto_backup_at: next.map(|t| at(t).into()),
        manual_count: u32::try_from(manual_count).unwrap_or(u32::MAX),
        auto_count: slotted,
        backups,
    })
}

impl Core {
    fn watch_backups(
        &self,
        WatchBackups { server_id }: WatchBackups,
        call: RpcContext,
    ) -> impl Stream<Item = Result<BackupsQueue, Failure<WatchBackupsError>>>
    + Send
    + use<> {
        let core = self.clone();
        let id = server_id.clone();
        checked(
            {
                let core = self.clone();
                async move { core.on_server(&call, &server_id).await }
            },
            move |_| {
                let sql = core.engine.pool().clone();
                sql.reactive([backups::key(&id)], move || {
                    let (core, id) = (core.clone(), id.clone());
                    async move { queue(&core, &id).await }
                })
                .scan(None, |last: &mut Option<BackupsQueue>, read| {
                    let item = match read {
                        Ok(queue) if last.as_ref() == Some(&queue) => None,
                        Ok(queue) => {
                            *last = Some(queue.clone());
                            Some(Ok(queue))
                        }
                        Err(error) => Some(Err(die(error))),
                    };
                    future::ready(Some(item))
                })
                .filter_map(future::ready)
            },
        )
    }

    async fn create_backup(
        &self,
        CreateBackup {
            server_id: id,
            name,
        }: CreateBackup,
        call: RpcContext,
    ) -> Result<CreateBackupSuccess, Failure<CreateBackupError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = backup_name(&name)?;
        let (backup, _) = self
            .backups
            .create(&id, name, Kind::Manual, caller.user_id())
            .await
            .map_err(|error| match error {
                backups::Error::Conflict(_) => fail(BackupSlotsFull {
                    server_id: id.clone(),
                }),
                backups::Error::Space(_) => fail(NoRoomForBackup {
                    server_id: id.clone(),
                }),
                error => die(format!("{error:#}")),
            })?;
        activity::log(
            &self.db,
            &caller,
            Some(&id),
            Action::BackupCreated { id: backup.clone() },
        )
        .await;
        Ok(CreateBackupSuccess { backup_id: backup })
    }

    /// Set the interval (hourly at most, monthly at least) and how many slots scheduled backups
    /// keep (none turns them off); the two splits add up to the slots. Keeping fewer than there
    /// are deletes the oldest: without `delete_excess` the answer only names them; with it, the
    /// call is dangerous, as deleting them by hand would be.
    async fn set_backup_options(
        &self,
        SetBackupOptions {
            server_id: id,
            split_automatic,
            split_manual,
            interval,
            delete_excess,
        }: SetBackupOptions,
        call: RpcContext,
    ) -> Result<BackupOptionsChange, Failure<SetBackupOptionsError>> {
        let caller = self.on_server(&call, &id).await?;
        let current = records::schedule(&self.db, &id).await.map_err(die)?;
        let interval_hours = interval.unwrap_or(current.interval_hours);
        if !(1..=24 * 31).contains(&interval_hours) {
            return Err(invalid_options(
                "Back up at most every hour and at least every 744 hours.",
            ));
        }
        let slots = || invalid_options(format!("There are {SLOTS} slots."));
        let keep = match (split_automatic, split_manual) {
            (Some(automatic), Some(manual)) if automatic + manual != SLOTS => {
                return Err(invalid_options(format!(
                    "Scheduled and manual slots add up to {SLOTS}."
                )));
            }
            (Some(automatic), _) => automatic,
            (None, Some(manual)) => {
                SLOTS.checked_sub(manual).ok_or_else(slots)?
            }
            (None, None) => current.keep,
        };
        if keep > SLOTS {
            return Err(slots());
        }
        let excess = records::excess(&self.db, &id, Kind::Scheduled, keep)
            .await
            .map_err(die)?;
        if !excess.is_empty() && !delete_excess {
            return Ok(BackupOptionsChange {
                applied: false,
                backup_ids: excess,
            });
        }
        let caller = if excess.is_empty() {
            caller
        } else {
            self.dangerous(&call).await?
        };
        records::set_schedule(
            &self.db,
            &id,
            records::Schedule {
                interval_hours,
                keep,
                ..current
            },
        )
        .await
        .map_err(die)?;
        self.backups.changed(&id);
        for old in &excess {
            self.backups
                .delete(&id, old)
                .await
                .map_err(|error| invalid_options(format!("{error:#}")))?;
            log_deleted(self, &caller, &id, old).await;
        }
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        Ok(BackupOptionsChange {
            applied: true,
            backup_ids: excess,
        })
    }

    async fn delete_backups(
        &self,
        DeleteBackups {
            server_id: id,
            backup_ids,
        }: DeleteBackups,
        call: RpcContext,
    ) -> Result<(), Failure<DeleteBackupsError>> {
        let caller = self.dangerous_on_server(&call, &id).await?;
        for backup in &backup_ids {
            self.backups.delete(&id, backup).await.map_err(
                |error| match error {
                    backups::Error::NotFound(message) => missing(message),
                    backups::Error::Conflict(_) => in_use(&id),
                    error => die(format!("{error:#}")),
                },
            )?;
            log_deleted(self, &caller, &id, backup).await;
        }
        Ok(())
    }

    async fn rename_backup(
        &self,
        RenameBackup {
            server_id: id,
            backup_id: backup,
            name,
        }: RenameBackup,
        call: RpcContext,
    ) -> Result<(), Failure<RenameBackupError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = backup_name(&name)?;
        if !records::rename(&self.db, &id, &backup, name)
            .await
            .map_err(die)?
        {
            return Err(missing(format!("There is no backup {backup}.")));
        }
        self.backups.changed(&id);
        activity::log(
            &self.db,
            &caller,
            Some(&id),
            Action::BackupRenamed { id: backup },
        )
        .await;
        Ok(())
    }

    /// Queued, so it answers before the restore is done.
    async fn restore_backup(
        &self,
        RestoreBackup {
            server_id: id,
            backup_id: backup,
        }: RestoreBackup,
        call: RpcContext,
    ) -> Result<(), Failure<RestoreBackupError>> {
        let caller = self.dangerous_on_server(&call, &id).await?;
        self.backups
            .restore(&id, &backup, caller.user_id())
            .await
            .map_err(|error| match error {
                backups::Error::NotFound(message) => missing(message),
                backups::Error::Conflict(_) => fail(ServerBusy {
                    server_id: id.clone(),
                    state: ServerState::Running,
                }),
                backups::Error::Server(error) => busy(&id, error),
                error => die(format!("{error:#}")),
            })?;
        activity::log(
            &self.db,
            &caller,
            Some(&id),
            Action::BackupRestored { id: backup },
        )
        .await;
        Ok(())
    }

    async fn retry_backup(
        &self,
        RetryBackup {
            server_id: id,
            backup_id: backup,
        }: RetryBackup,
        call: RpcContext,
    ) -> Result<(), Failure<RetryBackupError>> {
        let caller = self.on_server(&call, &id).await?;
        self.backups
            .retry(&id, &backup, caller.user_id())
            .await
            .map_err(|error| match error {
                backups::Error::NotFound(message) => missing(message),
                error => die(format!("{error:#}")),
            })?;
        Ok(())
    }

    async fn ack_operation(
        &self,
        AckOperation {
            server_id: id,
            operation_id,
        }: AckOperation,
        call: RpcContext,
    ) -> Result<(), Failure<AckOperationError>> {
        self.on_server(&call, &id).await?;
        operation(self, &id, operation_id, false).await
    }

    async fn cancel_operation(
        &self,
        CancelOperation {
            server_id: id,
            operation_id,
        }: CancelOperation,
        call: RpcContext,
    ) -> Result<(), Failure<CancelOperationError>> {
        self.on_server(&call, &id).await?;
        operation(self, &id, operation_id, true).await
    }
}

async fn log_deleted(core: &Core, caller: &Caller, server: &str, backup: &str) {
    activity::log(
        &core.db,
        caller,
        Some(server),
        Action::BackupDeleted {
            id: backup.to_owned(),
        },
    )
    .await;
}

/// Stop showing an operation that ended, or drop a queued one (a cancelled create takes its
/// backup with it).
async fn operation<E: From<NotFound>>(
    state: &CoreState,
    id: &str,
    operation: i64,
    cancel: bool,
) -> Result<(), Failure<E>> {
    let found = records::operation(&state.db, operation)
        .await
        .map_err(die)?
        .filter(|op| op.server_id == id);
    if found.is_none() {
        return Err(missing("There is no such operation."));
    }
    let done = if cancel {
        records::cancel(&state.db, id, operation).await
    } else {
        records::ack(&state.db, id, operation).await
    }
    .map_err(die)?;
    if !done {
        return Err(missing(if cancel {
            "Only a queued operation can be cancelled."
        } else {
            "The operation has not finished."
        }));
    }
    state.backups.changed(id);
    Ok(())
}
