use super::events::{InstallProgressReporter, emit_install_job};
use super::model::{
    InstallCleanup, InstallErrorContext, InstallErrorView, InstallJobDisplay,
    InstallJobEventKind, InstallJobSnapshot, InstallJobState, InstallJobStatus,
    InstallJobSupportDetails, InstallPhaseDetails, InstallPhaseId,
    InstallPostInstallEdit, InstallProgress, InstallProgressSecondary,
    InstallRequest, InstallRollbackState, InstallTarget,
    SharedInstanceInstallData,
};
use super::report::Report;
use super::shared_instance::{
    apply_shared_instance_content, apply_shared_instance_update,
    attach_pending_shared_instance, finalize_shared_instance_attachment,
    linked_server_icon, shared_instance_link, shared_instance_pack_location,
    shared_instance_update_requires_full_apply,
};
use super::{diagnostics, recovery, store};
use crate::ErrorKind;
use crate::api::pack::install_from::{
    CreatePack, CreatePackLocation, generate_pack_from_file,
    generate_pack_from_version_id_with_reporter, get_instance_from_pack,
    get_local_pack_instance,
};
use crate::api::pack::install_mrpack::{
    install_zipped_mrpack_files_with_reporter, mrpack_instance_paths,
};
use crate::error_code;
use crate::event::emit::emit_instance;
use crate::event::{EventSink, InstancePayloadType};
use crate::state::instances::adapters::sqlite::content_rows;
use crate::state::instances::commands::resolve_icon_path;
use crate::state::{
    CachedEntry, ContentSourceKind, Engine, IconConfig, Installs,
    InstanceInstallStage, InstanceLink, ModLoader, ProjectType,
};
use crate::util::fetch::DownloadReason;
use anyhow::{Context, bail};
use rsfx::sql_sqlite::SqliteClient;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use tokio::sync::{Mutex as AsyncMutex, MutexGuard, OwnedMutexGuard};
use uuid::Uuid;

/// What a new instance is made with, before its content installs.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub(crate) struct NewInstance {
    pub name: String,
    pub game_version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    pub icon_path: Option<String>,
    pub icon_config: Option<IconConfig>,
    pub link: InstanceLink,
}

impl NewInstance {
    pub(crate) async fn create(
        self,
        state: &Engine,
        id: Option<String>,
        folder: Option<String>,
    ) -> crate::Result<crate::state::InstanceMetadata> {
        crate::api::instance::create(
            state,
            self.name,
            self.game_version,
            self.loader,
            self.loader_version,
            self.icon_path,
            self.icon_config,
            self.link,
            id,
            folder,
        )
        .await
    }
}

/// The instance a modpack makes, from the pack's own name, versions and icon, unless `edit`
/// replaces them.
pub(crate) async fn modpack_instance(
    state: &Engine,
    location: CreatePackLocation,
    edit: Option<&InstallPostInstallEdit>,
) -> crate::Result<NewInstance> {
    let preview = match location {
        CreatePackLocation::FromFile { path } => get_local_pack_instance(&path),
        location => get_instance_from_pack(state, location).await?,
    };
    let icon_path = match edit.and_then(|edit| edit.icon_path.as_ref()) {
        Some(icon_path) => icon_path.clone(),
        None => preview
            .icon
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .or_else(|| preview.icon_url.clone()),
    };
    Ok(NewInstance {
        name: edit
            .and_then(|edit| edit.name.clone())
            .unwrap_or(preview.name),
        game_version: preview.game_version,
        loader: preview.modloader,
        loader_version: preview.loader_version,
        icon_path,
        icon_config: None,
        link: edit
            .and_then(|edit| edit.link.clone())
            .or(preview.link)
            .unwrap_or(InstanceLink::Unmanaged),
    })
}

/// The instance a share makes: its modpack's versions, or its own, and the linked server's icon
/// before the share's.
pub(crate) async fn shared_instance(
    state: &Engine,
    data: &SharedInstanceInstallData,
) -> crate::Result<NewInstance> {
    let linked_icon = match data.linked_server {
        Some(_) => Some(linked_server_icon(data, state).await?),
        None => None,
    };
    let icon_config = data
        .instance_icon_url
        .as_ref()
        .filter(|_| linked_icon.is_none())
        .and(data.instance_icon_config.clone())
        .filter(|config| config.validate().is_ok());
    let (game_version, loader, loader_version, icon_path) =
        if let Some(modpack) = data.modpack.clone() {
            let preview = get_instance_from_pack(
                state,
                shared_instance_pack_location(modpack),
            )
            .await?;
            (
                preview.game_version,
                preview.modloader,
                preview.loader_version,
                linked_icon
                    .or_else(|| data.instance_icon_url.clone())
                    .or_else(|| {
                        preview
                            .icon
                            .as_ref()
                            .map(|path| path.to_string_lossy().to_string())
                    })
                    .or(preview.icon_url),
            )
        } else {
            (
                data.game_version.clone(),
                data.loader,
                data.loader_version.clone(),
                linked_icon.or_else(|| data.instance_icon_url.clone()),
            )
        };
    Ok(NewInstance {
        name: data.name.clone(),
        game_version,
        loader,
        loader_version,
        icon_path,
        icon_config,
        link: shared_instance_link(data.modpack.as_ref()),
    })
}

/// Game settings files that pack updates prepare, detach or replace.
const SYNCED_OPTION_FILES: [&str; 4] = [
    "options.txt",
    "servers.dat",
    "hotbar.nbt",
    "command_history.txt",
];

pub(crate) fn target_lock(
    instance_id: &str,
    installs: &Installs,
) -> Arc<AsyncMutex<()>> {
    let mut targets = installs
        .targets
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    targets.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = targets.get(instance_id).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(AsyncMutex::new(()));
    targets.insert(instance_id.to_string(), Arc::downgrade(&lock));
    lock
}

fn reserve_target(
    target: &InstallTarget,
    installs: &Installs,
) -> crate::Result<Option<OwnedMutexGuard<()>>> {
    let instance_id = match target {
        InstallTarget::ExistingInstance { instance_id }
        | InstallTarget::NewInstance {
            instance_id: Some(instance_id),
        } => instance_id,
        InstallTarget::NewInstance { instance_id: None } => return Ok(None),
    };
    target_lock(instance_id, installs)
        .try_lock_owned()
        .map(Some)
        .context(ErrorKind::InputError(
            "this instance already has an active install job".to_string(),
        ))
}

pub async fn create_instance(
    name: String,
    game_version: String,
    loader: ModLoader,
    loader_version: Option<String>,
    icon_path: Option<String>,
    icon_config: Option<IconConfig>,
    link: InstanceLink,
    id: Option<String>,
    folder: Option<String>,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::CreateInstance {
            name,
            game_version,
            loader,
            loader_version,
            icon_path,
            icon_config,
            link,
            id,
            folder,
        },
    )
    .await
}

pub async fn create_modpack_instance(
    location: CreatePackLocation,
    post_install_edit: Option<InstallPostInstallEdit>,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::CreateModpackInstance {
            location,
            post_install_edit,
        },
    )
    .await
}

pub async fn create_shared_instance(
    data: SharedInstanceInstallData,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::CreateSharedInstance {
            data: Box::new(data),
        },
    )
    .await
}

/// Updates a shared instance to its latest version, or to `version` when an owner restores a
/// kept one.
pub async fn update_shared_instance(
    instance_id: String,
    version: Option<SharedInstanceInstallData>,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::UpdateSharedInstance {
            instance_id,
            version: version.map(Box::new),
        },
    )
    .await
}

pub async fn bulk_update_content(
    instance_id: String,
    updates: Vec<super::model::ContentUpdateSelection>,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::BulkUpdateContent {
            instance_id,
            updates,
        },
    )
    .await
}

pub async fn import_instance(
    launcher_type: crate::api::pack::import::ImportLauncherType,
    base_path: PathBuf,
    instance_folder: String,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::ImportInstance {
            launcher_type,
            base_path,
            instance_folder,
        },
    )
    .await
}

pub async fn duplicate_instance(
    source_instance_id: String,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    if crate::state::get_instance(&source_instance_id, &state.pool)
        .await?
        .is_some_and(|metadata| metadata.quarantined)
    {
        bail!(ErrorKind::InputError(
            "quarantined instances cannot be duplicated".to_string(),
        ));
    }

    start(
        state,
        InstallRequest::DuplicateInstance { source_instance_id },
    )
    .await
}

pub async fn install_existing_instance(
    instance_id: String,
    force: bool,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::InstallExistingInstance { instance_id, force },
    )
    .await
}

pub async fn wait_for_job(job_id: Uuid, state: &Engine) -> crate::Result<()> {
    let completion = store::completion_notification(job_id, &state.installs);
    loop {
        // Register before reading so completion during the query cannot be missed.
        let notified = completion.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let job = store::get_required(job_id, &state.pool).await?;
        if job.status == InstallJobStatus::Succeeded {
            return Ok(());
        }
        if job.status.is_finished() {
            bail!(ErrorKind::LauncherError(
                job.state
                    .rollback_error
                    .or(job.state.error)
                    .map(|error| error.message)
                    .unwrap_or_else(|| {
                        format!("installation {}", job.status.as_str())
                    }),
            ));
        }
        notified.await;
    }
}

pub async fn install_pack_to_existing_instance(
    instance_id: String,
    location: CreatePackLocation,
    post_install_edit: Option<InstallPostInstallEdit>,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    start(
        state,
        InstallRequest::InstallPackToExistingInstance {
            instance_id,
            location,
            post_install_edit,
        },
    )
    .await
}

pub async fn list_jobs(
    include_finished: bool,
    state: &Engine,
) -> crate::Result<Vec<InstallJobSnapshot>> {
    Ok(store::list(include_finished, &state.pool)
        .await?
        .into_iter()
        .map(|job| job.snapshot(&state.installs))
        .collect())
}

pub async fn get_job(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<InstallJobSnapshot> {
    Ok(store::get_required(job_id, &state.pool)
        .await?
        .snapshot(&state.installs))
}

pub async fn job_support_details(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<InstallJobSupportDetails> {
    let job = store::get_required(job_id, &state.pool).await?;
    let details = diagnostics::build_job_support_details(&job, state).await?;
    Ok(InstallJobSupportDetails {
        details,
        finished_modified: job
            .status
            .is_finished()
            .then(|| job.modified.timestamp()),
    })
}

pub async fn job_support_paste_url(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<Option<String>> {
    store::get_support_paste_url(job_id, &state.pool).await
}

pub async fn set_job_support_paste_url(
    job_id: Uuid,
    url: String,
    finished_modified: i64,
    state: &Engine,
) -> crate::Result<()> {
    store::set_support_paste_url(job_id, &url, finished_modified, &state.pool)
        .await
}

/// Keeps retry setup out of the command's future.
#[inline(never)]
pub fn retry_job(
    job_id: Uuid,
    state: &Arc<Engine>,
) -> impl std::future::Future<Output = crate::Result<InstallJobSnapshot>> + Send
{
    Box::pin(retry_job_inner(job_id, state))
}

async fn retry_job_inner(
    job_id: Uuid,
    state: &Arc<Engine>,
) -> crate::Result<InstallJobSnapshot> {
    let _admission = state.installs.admission.lock().await;
    let mut job = store::get_required(job_id, &state.pool).await?;
    tracing::info!(
        %job_id,
        kind = ?job.kind,
        instance_id = ?current_instance_id(&job.state),
        "Retrying install"
    );

    if !matches!(
        job.status,
        InstallJobStatus::Failed | InstallJobStatus::Interrupted
    ) {
        bail!(ErrorKind::InputError(
            "only failed or interrupted install jobs can be retried"
                .to_string(),
        ));
    }
    let request = store::get_required_request(job_id, &state.pool).await?;

    if let Some(instance_id) = current_instance_id(&job.state) {
        store::ensure_no_pending_recovery(
            &instance_id,
            Some(job_id),
            &state.pool,
        )
        .await?;
    }

    let cleanup_target_guard =
        reserve_target(&job.state.target, &state.installs)?;

    if job.state.rollback_error.is_some() {
        recovery::apply_cleanup(&job.state, state).await?;
        let recovered = job.state.clone();
        job.state.rollback_error = None;
        job.state.paths.staging_dir = None;
        store::update_status(
            job_id,
            job.status,
            &job.state,
            &state.pool,
            &state.installs,
        )
        .await?;
        recovery::clear_staging_dir(&recovered, &state.content_store).await;
    }

    drop(cleanup_target_guard);
    let mut target_guard = reserve_target(&request.target(), &state.installs)?;
    job.state.target = request.target();
    job.state.cleanup = request.cleanup();
    job.state.rollback = None;
    job.state.paths.staging_dir = None;
    job.state.error = None;
    job.state.rollback_error = None;
    job.state.context = None;
    job.state.progress.phase = InstallPhaseId::PreparingInstance;
    job.state.progress.progress = None;
    job.state.progress.details = InstallPhaseDetails::Empty;
    job.state.record_event(InstallJobEventKind::JobQueued {
        kind: request.kind(),
    });

    let record = match store::update_status(
        job_id,
        InstallJobStatus::Queued,
        &job.state,
        &state.pool,
        &state.installs,
    )
    .await
    {
        Ok(record) => record,
        Err(error) => {
            if let Err(cleanup_error) =
                recovery::apply_cleanup(&job.state, state).await
            {
                tracing::error!(
                    "Error cleaning up unqueued install job {job_id}: {cleanup_error}"
                );
            }
            return Err(error);
        }
    };
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;

    if let Err(error) =
        diagnostics::install_step(job_id, "prepare_instance", || {
            prepare_initial_instance(job_id, &request, &mut job.state, state)
        })
        .await
    {
        let error_view = install_error_view(
            job.state.progress.phase,
            &error,
            job.state.context.clone(),
        );
        if let Err(terminal_error) =
            terminalize_failed_job(job_id, job.state, error_view, state).await
        {
            tracing::error!(
                "Failed to terminalize retried install job {job_id}: {terminal_error}"
            );
        }
        return Err(error);
    }
    let record = match store::update_state(
        job_id,
        &job.state,
        &state.pool,
        &state.installs,
    )
    .await
    {
        Ok(record) => record,
        Err(error) => {
            let error_view = install_error_view(
                job.state.progress.phase,
                &error,
                job.state.context.clone(),
            );
            if let Err(terminal_error) =
                terminalize_failed_job(job_id, job.state, error_view, state)
                    .await
            {
                tracing::error!(
                    "Failed to terminalize retried install job {job_id}: {terminal_error}"
                );
            }
            return Err(error);
        }
    };
    if target_guard.is_none() {
        target_guard = reserve_target(&job.state.target, &state.installs)?;
    }
    if let Err(error) = lock_install_target(&job.state, state).await {
        let error_view = install_error_view(
            job.state.progress.phase,
            &error,
            job.state.context.clone(),
        );
        if let Err(terminal_error) =
            terminalize_failed_job(job_id, job.state, error_view, state).await
        {
            tracing::error!(
                "Failed to terminalize retried install job {job_id}: {terminal_error}"
            );
        }
        return Err(error);
    }
    let registration = super::control::register(job_id, &state.installs);
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;
    spawn_job(job_id, registration, target_guard, Arc::clone(state));

    Ok(record.snapshot(&state.installs))
}

pub async fn pause_job(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<InstallJobSnapshot> {
    set_job_paused(job_id, true, state).await
}

pub async fn resume_job(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<InstallJobSnapshot> {
    set_job_paused(job_id, false, state).await
}

async fn set_job_paused(
    job_id: Uuid,
    paused: bool,
    state: &Engine,
) -> crate::Result<InstallJobSnapshot> {
    let job = store::get_required(job_id, &state.pool).await?;
    if !job.snapshot(&state.installs).can_pause {
        bail!(ErrorKind::InputError(
            "install job cannot be paused or resumed".to_string(),
        ));
    }
    let control = super::control::get(job_id, &state.installs).ok_or(
        ErrorKind::InputError("install worker is unavailable".to_string()),
    )?;
    control.set_paused(paused)?;
    let snapshot = store::get_required(job_id, &state.pool)
        .await?
        .snapshot(&state.installs);
    emit_install_job(&state.events, &snapshot).await?;
    Ok(snapshot)
}

pub async fn cancel_job(
    job_id: Uuid,
    state: &Engine,
) -> crate::Result<InstallJobSnapshot> {
    let job = store::get_required(job_id, &state.pool).await?;
    if job.snapshot(&state.installs).canceling {
        return Ok(job.snapshot(&state.installs));
    }
    if !job.snapshot(&state.installs).can_cancel {
        bail!(ErrorKind::InputError(
            "install job cannot be canceled".to_string(),
        ));
    }
    let control = super::control::get(job_id, &state.installs).ok_or(
        ErrorKind::InputError("install worker is unavailable".to_string()),
    )?;
    control.cancel()?;
    let snapshot = store::get_required(job_id, &state.pool)
        .await?
        .snapshot(&state.installs);
    emit_install_job(&state.events, &snapshot).await?;
    Ok(snapshot)
}

/// The caller must retain both guards until the instance has been removed.
/// This prevents a new install from starting after cancellation has finished.
pub(crate) async fn cancel_jobs_for_instance_deletion<'a>(
    instance_id: &str,
    state: &'a Engine,
) -> crate::Result<(MutexGuard<'a, ()>, OwnedMutexGuard<()>)> {
    let admission = state.installs.admission.lock().await;
    let jobs =
        store::list_active_for_instance(instance_id, &state.pool).await?;
    for job in &jobs {
        if let Some(control) = super::control::get(job.id, &state.installs) {
            // A finishing worker cannot be canceled, but must still finish before deletion.
            let _ = control.cancel();
        }
    }
    let target_guard =
        target_lock(instance_id, &state.installs).lock_owned().await;
    for mut job in
        store::list_active_for_instance(instance_id, &state.pool).await?
    {
        let canceled_phase = job.state.progress.phase;
        job.state.error = Some(InstallErrorView::from_message(
            "canceled",
            canceled_phase,
            "Install canceled because the instance was deleted",
        ));
        job.state.record_event(InstallJobEventKind::JobCanceled {
            phase: canceled_phase,
        });

        let Some(record) = store::finish_active(
            job.id,
            InstallJobStatus::Canceled,
            &job.state,
            &state.pool,
            &state.installs,
        )
        .await?
        else {
            continue;
        };

        store::dismiss(job.id, &state.pool).await?;
        emit_install_job(&state.events, &record.snapshot(&state.installs))
            .await?;
    }

    for job in jobs {
        store::dismiss(job.id, &state.pool).await?;
    }
    Ok((admission, target_guard))
}

pub async fn dismiss_job(job_id: Uuid, state: &Engine) -> crate::Result<()> {
    store::dismiss(job_id, &state.pool).await
}

/// Keeps shared setup out of every install command's future.
#[inline(never)]
fn start(
    state: &Arc<Engine>,
    request: InstallRequest,
) -> impl std::future::Future<Output = crate::Result<InstallJobSnapshot>> + Send
{
    Box::pin(start_inner(state, request))
}

async fn start_inner(
    state: &Arc<Engine>,
    request: InstallRequest,
) -> crate::Result<InstallJobSnapshot> {
    let _admission = state.installs.admission.lock().await;
    let mut target_guard = reserve_target(&request.target(), &state.installs)?;
    if let InstallTarget::ExistingInstance { instance_id } = request.target() {
        store::ensure_no_pending_recovery(&instance_id, None, &state.pool)
            .await?;
    }
    let id = Uuid::new_v4();
    let mut job_state = InstallJobState::new(&request);
    tracing::info!(
        job_id = %id,
        kind = ?request.kind(),
        instance_id = ?current_instance_id(&job_state),
        "Queuing install"
    );
    set_initial_display(&request, &mut job_state);
    let record = store::insert(
        id,
        &request,
        &job_state,
        InstallJobStatus::Queued,
        &state.pool,
    )
    .await?;
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;

    if let Err(error) =
        diagnostics::install_step(id, "prepare_instance", || {
            prepare_initial_instance(id, &request, &mut job_state, state)
        })
        .await
    {
        let error_view = install_error_view(
            job_state.progress.phase,
            &error,
            job_state.context.clone(),
        );
        if let Err(terminal_error) =
            terminalize_failed_job(id, job_state, error_view, state).await
        {
            tracing::error!(
                "Failed to terminalize install job {id} after setup error: {terminal_error}"
            );
        }
        return Err(error);
    }
    let record = match store::update_state(
        id,
        &job_state,
        &state.pool,
        &state.installs,
    )
    .await
    {
        Ok(record) => record,
        Err(error) => {
            let error_view = install_error_view(
                job_state.progress.phase,
                &error,
                job_state.context.clone(),
            );
            if let Err(terminal_error) =
                terminalize_failed_job(id, job_state, error_view, state).await
            {
                tracing::error!(
                    "Failed to terminalize install job {id} after setup error: {terminal_error}"
                );
            }
            return Err(error);
        }
    };
    if target_guard.is_none() {
        target_guard = reserve_target(&job_state.target, &state.installs)?;
    }
    if let Err(error) = lock_install_target(&job_state, state).await {
        let error_view = install_error_view(
            job_state.progress.phase,
            &error,
            job_state.context.clone(),
        );
        if let Err(terminal_error) =
            terminalize_failed_job(id, job_state, error_view, state).await
        {
            tracing::error!(
                "Failed to terminalize install job {id} after setup error: {terminal_error}"
            );
        }
        return Err(error);
    }
    let registration = super::control::register(id, &state.installs);
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;
    spawn_job(id, registration, target_guard, Arc::clone(state));
    Ok(record.snapshot(&state.installs))
}

async fn prepare_initial_instance(
    job_id: Uuid,
    request: &InstallRequest,
    job_state: &mut InstallJobState,
    state: &Engine,
) -> crate::Result<()> {
    match request.clone() {
        InstallRequest::CreateInstance {
            name,
            game_version,
            loader,
            loader_version,
            icon_path,
            icon_config,
            link,
            id,
            folder,
        } => {
            diagnostics::install_step(
                job_id,
                "prepare_new_instance",
                || async move {
                    let metadata = Box::pin(crate::api::instance::create(
                        state,
                        name,
                        game_version,
                        loader,
                        loader_version,
                        icon_path,
                        icon_config,
                        link,
                        id,
                        folder,
                    ))
                    .await?;
                    set_display(
                        job_state,
                        metadata.instance.name,
                        metadata.instance.icon_path,
                    );
                    set_instance_id(job_state, metadata.instance.id);
                    Ok(())
                },
            )
            .await?
        }
        InstallRequest::CreateModpackInstance {
            location,
            post_install_edit,
        } => {
            diagnostics::install_step(
                job_id,
                "prepare_modpack_instance",
                || async move {
                    let metadata = modpack_instance(
                        state,
                        location,
                        post_install_edit.as_ref(),
                    )
                    .await?
                    .create(state, None, None)
                    .await?;
                    set_display(
                        job_state,
                        metadata.instance.name,
                        metadata.instance.icon_path,
                    );
                    set_instance_id(job_state, metadata.instance.id);
                    Ok(())
                },
            )
            .await?
        }
        InstallRequest::CreateSharedInstance { data } => {
            diagnostics::install_step(
                job_id,
                "prepare_shared_instance",
                || async move {
                    let metadata = shared_instance(state, &data)
                        .await?
                        .create(state, None, None)
                        .await?;
                    set_display(
                        job_state,
                        metadata.instance.name,
                        metadata.instance.icon_path,
                    );
                    let instance_id = metadata.instance.id;
                    set_instance_id(job_state, instance_id.clone());
                    attach_pending_shared_instance(
                        &instance_id,
                        &data,
                        &state.pool,
                    )
                    .await?;
                    emit_instance(
                        &state.events,
                        &instance_id,
                        InstancePayloadType::Edited,
                    )
                    .await?;
                    Ok(())
                },
            )
            .await?
        }
        InstallRequest::ImportInstance {
            instance_folder, ..
        } => {
            diagnostics::install_step(
                job_id,
                "prepare_import_instance",
                || async move {
                    let metadata = Box::pin(crate::api::instance::create(
                        state,
                        instance_folder,
                        "1.19.4".to_string(),
                        ModLoader::Vanilla,
                        Some("latest".to_string()),
                        None,
                        None,
                        InstanceLink::Unmanaged,
                        None,
                        None,
                    ))
                    .await?;
                    set_display(
                        job_state,
                        metadata.instance.name,
                        metadata.instance.icon_path,
                    );
                    set_instance_id(job_state, metadata.instance.id);
                    Ok(())
                },
            )
            .await?
        }
        InstallRequest::DuplicateInstance { source_instance_id } => {
            diagnostics::install_step(
                job_id,
                "prepare_duplicate_instance",
                || async move {
                    let metadata = crate::state::get_instance(
                        &source_instance_id,
                        &state.pool,
                    )
                    .await?
                    .ok_or(ErrorKind::InputError(
                        "unknown instance".to_string(),
                    ))?;
                    let created = Box::pin(crate::api::instance::create(
                        state,
                        metadata.instance.name,
                        metadata.applied_content_set.game_version,
                        metadata.applied_content_set.loader,
                        metadata.applied_content_set.loader_version,
                        metadata.instance.icon_path,
                        None,
                        metadata.link,
                        None,
                        None,
                    ))
                    .await?;
                    set_display(
                        job_state,
                        created.instance.name,
                        created.instance.icon_path,
                    );
                    set_instance_id(job_state, created.instance.id);
                    Ok(())
                },
            )
            .await?
        }
        InstallRequest::InstallExistingInstance { instance_id, .. }
        | InstallRequest::InstallPackToExistingInstance {
            instance_id, ..
        }
        | InstallRequest::BulkUpdateContent { instance_id, .. }
        | InstallRequest::UpdateSharedInstance { instance_id, .. } => {
            diagnostics::install_step(
                job_id,
                "prepare_existing_instance",
                || async move {
                    prepare_existing_rollback(
                        job_id,
                        request,
                        job_state,
                        &state.pool,
                        &instance_id,
                    )
                    .await?;
                    Ok(())
                },
            )
            .await?
        }
    }

    Ok(())
}

fn spawn_job(
    job_id: Uuid,
    registration: super::control::Registration,
    target_guard: Option<OwnedMutexGuard<()>>,
    state: Arc<Engine>,
) {
    tracing::info!(%job_id, "Dispatching install worker");
    tokio::spawn(async move {
        let _target_guard = target_guard;
        if let Err(error) = diagnostics::install_step(job_id, "run_job", || {
            run_job(job_id, &registration.control, &state)
        })
        .await
        {
            let failure = error.to_string();
            tracing::error!("Install job {job_id} terminated: {failure}");
            if let Err(error) =
                terminalize_stranded_job(job_id, failure, &state).await
            {
                tracing::error!(
                    "Failed to terminalize stranded install job {job_id}: {error}"
                );
            }
        }
    });
}

fn run_job<'a>(
    job_id: Uuid,
    control: &'a std::sync::Arc<super::control::InstallControl>,
    state: &'a Arc<Engine>,
) -> impl Future<Output = crate::Result<()>> + Send + 'a {
    Box::pin(run_job_inner(job_id, control, state))
}

async fn run_job_inner(
    job_id: Uuid,
    control: &std::sync::Arc<super::control::InstallControl>,
    state: &Arc<Engine>,
) -> crate::Result<()> {
    let mut job = store::get_required(job_id, &state.pool).await?;

    if job.status != InstallJobStatus::Queued {
        return Ok(());
    }

    let _install_permit = if control.checkpoint().await.is_ok() {
        tokio::select! {
            permit = state.installs.job_semaphore.acquire() => Some(permit?),
            () = control.canceled() => None,
        }
    } else {
        None
    };
    job = store::get_required(job_id, &state.pool).await?;

    if job.status != InstallJobStatus::Queued {
        return Ok(());
    }

    let request = store::get_required_request(job_id, &state.pool).await?;
    let mut job_state = job.state.clone();
    job_state.record_event(InstallJobEventKind::JobStarted);
    let Some(record) = store::update_status_if(
        job_id,
        InstallJobStatus::Queued,
        InstallJobStatus::Running,
        &job_state,
        &state.pool,
        &state.installs,
    )
    .await?
    else {
        return Ok(());
    };
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;

    let mut result = match control.checkpoint().await {
        Ok(()) => {
            super::control::CURRENT_INSTALL
                .scope(
                    control.clone(),
                    diagnostics::install_step(job_id, "run_request", || {
                        run_request(job_id, &request, &mut job_state, state)
                    }),
                )
                .await
        }
        Err(error) => Err(error),
    };
    if result.is_ok() {
        if let Err(error) = control.finish_work().await {
            result = Err(error);
        }
    } else {
        control.finish_failed();
    }
    if let Ok(record) = store::get_required(job_id, &state.pool).await {
        let status = record.status;
        job_state = record.state;
        if status != InstallJobStatus::Running {
            return Ok(());
        }
    }

    let result = match result {
        Ok(Some(instance_id)) => {
            set_instance_id(&mut job_state, instance_id.clone());
            Ok(instance_id)
        }
        Ok(None) => Err(ErrorKind::InputError(
            "install job completed without an instance id".to_string(),
        )
        .into()),
        Err(error) => Err(error),
    };

    match result {
        Ok(instance_id) => {
            job_state.record_event(InstallJobEventKind::JobSucceeded {
                instance_id: Some(instance_id.clone()),
            });
            job_state.progress.phase = InstallPhaseId::Finalizing;
            job_state.progress.progress = None;
            job_state.progress.details = InstallPhaseDetails::Empty;
            job_state.error = None;
            job_state.rollback_error = None;
            job_state.context = None;
            if let Some(record) = store::complete_success(
                job_id,
                &job_state,
                &state.pool,
                &state.installs,
            )
            .await?
            {
                recovery::clear_staging_dir(&job_state, &state.content_store)
                    .await;
                if let Err(error) = emit_instance(
                    &state.events,
                    &instance_id,
                    InstancePayloadType::Edited,
                )
                .await
                {
                    tracing::warn!(
                        "Failed to emit completed instance {instance_id}: {error}"
                    );
                }
                emit_install_job(
                    &state.events,
                    &record.snapshot(&state.installs),
                )
                .await?;
            }
        }
        Err(error) => {
            tracing::error!("Install job {job_id} failed: {error}");
            let error_view = if control.is_canceling() {
                InstallErrorView::from_message(
                    "canceled",
                    job_state.progress.phase,
                    "install was canceled",
                )
            } else {
                install_error_view(
                    job_state.progress.phase,
                    &error,
                    job_state.context.clone(),
                )
            };
            terminalize_failed_job(job_id, job_state, error_view, state)
                .await?;
        }
    }

    Ok(())
}

async fn terminalize_stranded_job(
    job_id: Uuid,
    message: String,
    state: &Engine,
) -> crate::Result<()> {
    let job = store::get_required(job_id, &state.pool).await?;
    if !matches!(
        job.status,
        InstallJobStatus::Queued | InstallJobStatus::Running
    ) {
        return Ok(());
    }

    let error_view = InstallErrorView::from_message(
        "install_worker_terminated",
        job.state.progress.phase,
        message,
    );
    terminalize_failed_job(job_id, job.state, error_view, state).await
}

fn terminalize_failed_job<'a>(
    job_id: Uuid,
    job_state: InstallJobState,
    error_view: InstallErrorView,
    state: &'a Engine,
) -> impl Future<Output = crate::Result<()>> + Send + 'a {
    Box::pin(terminalize_failed_job_inner(
        job_id, job_state, error_view, state,
    ))
}

async fn terminalize_failed_job_inner(
    job_id: Uuid,
    mut job_state: InstallJobState,
    error_view: InstallErrorView,
    state: &Engine,
) -> crate::Result<()> {
    let failed_phase = job_state.progress.phase;
    let canceled = error_view.code == "canceled";
    if canceled {
        job_state.record_event(InstallJobEventKind::JobCanceled {
            phase: failed_phase,
        });
    } else {
        job_state.record_event(InstallJobEventKind::Failed {
            phase: failed_phase,
            code: error_view.code.clone(),
            message: error_view.message.clone(),
        });
    }
    job_state.error = Some(error_view);
    job_state.rollback_error = None;
    job_state.progress.phase = InstallPhaseId::RollingBack;
    job_state.progress.progress = None;
    job_state.progress.details = InstallPhaseDetails::Empty;
    job_state.record_event(InstallJobEventKind::RollbackStarted {
        cleanup: job_state.cleanup.clone(),
    });

    let cleanup_succeeded = match diagnostics::install_step(
        job_id,
        "rollback",
        || recovery::apply_cleanup(&job_state, state),
    )
    .await
    {
        Ok(()) => {
            job_state.record_event(InstallJobEventKind::RollbackCompleted);
            clear_deleted_new_instance_id(&mut job_state);
            true
        }
        Err(rollback_error) => {
            tracing::error!(
                "Error rolling back failed install job {job_id}: {rollback_error}"
            );
            job_state.rollback_error = Some(install_error_view(
                InstallPhaseId::RollingBack,
                &rollback_error,
                None,
            ));
            job_state.record_event(InstallJobEventKind::RollbackFailed {
                message: rollback_error.to_string(),
            });
            false
        }
    };

    if let Some(record) = store::finish_active(
        job_id,
        if canceled && cleanup_succeeded {
            InstallJobStatus::Canceled
        } else {
            InstallJobStatus::Failed
        },
        &job_state,
        &state.pool,
        &state.installs,
    )
    .await?
    {
        if cleanup_succeeded {
            recovery::clear_staging_dir(&job_state, &state.content_store).await;
        }
        emit_install_job(&state.events, &record.snapshot(&state.installs))
            .await?;
    }

    Ok(())
}

async fn run_request(
    job_id: Uuid,
    request: &InstallRequest,
    job_state: &mut InstallJobState,
    state: &Arc<Engine>,
) -> crate::Result<Option<String>> {
    match request.clone() {
        InstallRequest::CreateInstance {
            name,
            game_version,
            loader,
            loader_version: _,
            icon_path: _,
            icon_config: _,
            link: _,
            id: _,
            folder: _,
        } => {
            diagnostics::install_step(
                job_id,
                "create_instance",
                || async move {
                    let Some(instance_id) = current_instance_id(job_state)
                    else {
                        bail!(ErrorKind::InputError(
                            "install job is missing its instance id"
                                .to_string(),
                        ));
                    };
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::PreparingInstance,
                        InstallPhaseDetails::Instance { name: name.clone() },
                    )
                    .await?;
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::DownloadingMinecraft,
                        InstallPhaseDetails::Minecraft {
                            game_version,
                            loader,
                        },
                    )
                    .await?;
                    let context =
                crate::state::instances::commands::get_instance_launch_context(
                    &instance_id,
                    &state.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
                    crate::launcher::install_minecraft_with_reporter(
                        &context,
                        false,
                        Some(InstallProgressReporter::new(
                            job_id,
                            job_state.clone(),
                            state,
                        )),
                        state,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::CreateModpackInstance {
            location,
            post_install_edit,
        } => {
            diagnostics::install_step(
                job_id,
                "create_modpack_instance",
                || async move {
                    let Some(instance_id) = current_instance_id(job_state)
                    else {
                        bail!(ErrorKind::InputError(
                            "install job is missing its instance id"
                                .to_string(),
                        ));
                    };
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::ResolvingPack,
                        modpack_details(&location),
                    )
                    .await?;
                    install_pack(
                        &Report::Job {
                            id: job_id,
                            state: job_state,
                        },
                        location,
                        instance_id.clone(),
                        DownloadReason::Modpack,
                        false,
                        state,
                        false,
                        false,
                    )
                    .await?;
                    apply_post_install_edit(
                        &instance_id,
                        post_install_edit,
                        state,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::CreateSharedInstance { data } => {
            diagnostics::install_step(
                job_id,
                "create_shared_instance",
                || async move {
                    let Some(instance_id) = current_instance_id(job_state)
                    else {
                        bail!(ErrorKind::InputError(
                            "install job is missing its instance id"
                                .to_string(),
                        ));
                    };
                    apply_shared_instance_content(
                        &mut Report::Job {
                            id: job_id,
                            state: job_state,
                        },
                        state,
                        &instance_id,
                        &data,
                    )
                    .await?;

                    finalize_shared_instance_attachment(
                        &instance_id,
                        &data,
                        state,
                    )
                    .await?;
                    emit_instance(
                        &state.events,
                        &instance_id,
                        InstancePayloadType::Edited,
                    )
                    .await?;

                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::ImportInstance {
            launcher_type,
            base_path,
            instance_folder,
        } => {
            diagnostics::install_step(
                job_id,
                "import_instance",
                || async move {
                    let Some(instance_id) = current_instance_id(job_state)
                    else {
                        bail!(ErrorKind::InputError(
                            "install job is missing its instance id"
                                .to_string(),
                        ));
                    };
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::PreparingInstance,
                        InstallPhaseDetails::Import {
                            launcher_type,
                            instance_folder: instance_folder.clone(),
                        },
                    )
                    .await?;
                    Box::pin(
                        crate::api::pack::import::import_instance_with_reporter(
                            state,
                            &instance_id,
                            launcher_type,
                            base_path,
                            instance_folder,
                            InstallProgressReporter::new(
                                job_id,
                                job_state.clone(),
                                state,
                            ),
                        ),
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::DuplicateInstance { source_instance_id } => {
            diagnostics::install_step(
                job_id,
                "duplicate_instance",
                || async move {
                    let Some(instance_id) = current_instance_id(job_state)
                    else {
                        bail!(ErrorKind::InputError(
                            "install job is missing its instance id"
                                .to_string(),
                        ));
                    };
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::PreparingInstance,
                        InstallPhaseDetails::Empty,
                    )
                    .await?;
                    Box::pin(
            crate::api::pack::import::copy_dotminecraft_with_reporter(
                state,
                &instance_id,
                crate::api::instance::get_full_path(state, &source_instance_id)
                    .await?,
                &state.io_semaphore,
                InstallProgressReporter::new(
                    job_id,
                    job_state.clone(),
                    state,
                ),
                InstallPhaseDetails::Empty,
				),
            )
            .await?;
                    let context =
                crate::state::instances::commands::get_instance_launch_context(
                    &instance_id,
                    &state.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
                    crate::launcher::install_minecraft_with_reporter(
                        &context,
                        false,
                        Some(InstallProgressReporter::new(
                            job_id,
                            job_state.clone(),
                            state,
                        )),
                        state,
                    )
                    .await?;
                    emit_instance(
                        &state.events,
                        &instance_id,
                        InstancePayloadType::Edited,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::InstallExistingInstance { instance_id, force } => {
            diagnostics::install_step(
                job_id,
                "install_existing_instance",
                || async move {
                    prepare_existing_rollback(
                        job_id,
                        request,
                        job_state,
                        &state.pool,
                        &instance_id,
                    )
                    .await?;
                    lock_instance(&instance_id, state).await?;
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::DownloadingMinecraft,
                        InstallPhaseDetails::Empty,
                    )
                    .await?;
                    let context =
                crate::state::instances::commands::get_instance_launch_context(
                    &instance_id,
                    &state.pool,
                )
                .await?
                .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
                    crate::launcher::install_minecraft_with_reporter(
                        &context,
                        force,
                        Some(InstallProgressReporter::new(
                            job_id,
                            job_state.clone(),
                            state,
                        )),
                        state,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::InstallPackToExistingInstance {
            instance_id,
            location,
            post_install_edit,
        } => {
            diagnostics::install_step(
                job_id,
                "install_pack_to_existing_instance",
                || async move {
                    prepare_existing_rollback(
                        job_id,
                        request,
                        job_state,
                        &state.pool,
                        &instance_id,
                    )
                    .await?;
                    lock_instance(&instance_id, state).await?;
                    prepare_update_backup(
                        job_id, request, None, job_state, state,
                    )
                    .await?;
                    state.before_pack_update(&instance_id).await?;
                    let preserve_icon =
                        !instance_icon_is_replaceable(&instance_id, state)
                            .await?;
                    let disabled_project_ids = remove_existing_pack_content(
                        &Report::Job {
                            id: job_id,
                            state: job_state,
                        },
                        state,
                        &instance_id,
                    )
                    .await?;
                    install_pack(
                        &Report::Job {
                            id: job_id,
                            state: job_state,
                        },
                        location,
                        instance_id.clone(),
                        DownloadReason::Modpack,
                        false,
                        state,
                        false,
                        preserve_icon,
                    )
                    .await?;
                    restore_disabled_projects(
                        &instance_id,
                        disabled_project_ids,
                        state,
                    )
                    .await?;
                    apply_post_install_edit(
                        &instance_id,
                        post_install_edit,
                        state,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::BulkUpdateContent {
            instance_id,
            updates,
        } => {
            diagnostics::install_step(
                job_id,
                "bulk_update_content",
                || async move {
                    lock_instance(&instance_id, state).await?;
                    update_progress(
                        job_id,
                        job_state,
                        state,
                        InstallPhaseId::ResolvingPack,
                        InstallPhaseDetails::Empty,
                    )
                    .await?;
                    let plan = Box::pin(
                        crate::state::instances::commands::plan_bulk_update(
                            &instance_id,
                            &updates,
                            state,
                        ),
                    )
                    .await?;
                    prepare_update_backup(
                        job_id, request, None, job_state, state,
                    )
                    .await?;
                    crate::state::instances::commands::apply_bulk_update(
                        &instance_id,
                        plan,
                        InstallProgressReporter::new(
                            job_id,
                            job_state.clone(),
                            state,
                        ),
                        state,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
        InstallRequest::UpdateSharedInstance {
            instance_id,
            version,
        } => {
            diagnostics::install_step(
                job_id,
                "update_shared_instance",
                || async move {
                    prepare_existing_rollback(
                        job_id,
                        request,
                        job_state,
                        &state.pool,
                        &instance_id,
                    )
                    .await?;
                    lock_instance(&instance_id, state).await?;
                    let data = match version {
                    Some(version) => *version,
                    None => diagnostics::install_step(
                        job_id,
                        "resolve_shared_instance_update",
                        || {
                            crate::api::instance::shared_instance_update_data(
                                &instance_id,
                                state,
                            )
                        },
                    )
                    .await?,
                };
                    prepare_update_backup(
                        job_id,
                        request,
                        Some(&data),
                        job_state,
                        state,
                    )
                    .await?;
                    let disabled_project_ids =
                        disabled_project_ids(&instance_id, state).await?;
                    apply_shared_instance_update(
                        &mut Report::Job {
                            id: job_id,
                            state: job_state,
                        },
                        state,
                        &instance_id,
                        &data,
                    )
                    .await?;
                    restore_disabled_projects(
                        &instance_id,
                        disabled_project_ids,
                        state,
                    )
                    .await?;
                    finalize_shared_instance_attachment(
                        &instance_id,
                        &data,
                        state,
                    )
                    .await?;
                    emit_instance(
                        &state.events,
                        &instance_id,
                        InstancePayloadType::Edited,
                    )
                    .await?;
                    Ok(Some(instance_id))
                },
            )
            .await
        }
    }
}

pub(crate) async fn apply_post_install_edit(
    instance_id: &str,
    edit: Option<InstallPostInstallEdit>,
    state: &Engine,
) -> crate::Result<()> {
    let Some(mut edit) = edit else {
        return Ok(());
    };

    if edit.name.is_none() && edit.icon_path.is_none() && edit.link.is_none() {
        return Ok(());
    }

    if let Some(icon_path) = edit.icon_path.take() {
        let icon_path = match icon_path {
            Some(icon_path) => {
                resolve_icon_path(Some(&icon_path), false, state).await?
            }
            None => None,
        };
        edit.icon_path = Some(icon_path);
    }

    crate::api::instance::edit(
        state,
        instance_id,
        crate::state::instances::commands::EditInstance {
            name: edit.name,
            icon_path: edit.icon_path,
            link: edit.link,
            ..Default::default()
        },
    )
    .await?;
    emit_instance(&state.events, instance_id, InstancePayloadType::Edited)
        .await?;

    Ok(())
}

pub(crate) async fn disabled_project_ids(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<HashSet<String>> {
    Ok(crate::state::instances::commands::list_project_files(
        instance_id,
        state,
    )
    .await?
    .into_iter()
    .filter_map(|file| (!file.enabled).then_some(file.project_id?))
    .collect())
}

pub(crate) async fn remove_existing_pack_content(
    report: &Report<'_>,
    state: &Engine,
    instance_id: &str,
) -> crate::Result<HashSet<String>> {
    // A server's pack install plans the update over the files it tracks.
    if state.side == contracts::Side::Server {
        return Ok(HashSet::new());
    }
    let metadata = crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or(ErrorKind::InputError("unknown instance".to_string()))?;
    match &metadata.link {
        InstanceLink::ModrinthModpack { .. }
        | InstanceLink::ServerProjectModpack { .. } => {}
        InstanceLink::ImportedModpack { .. } => {
            remove_pack_content_entries(instance_id, &metadata, state).await?;
            return Ok(HashSet::new());
        }
        _ => return Ok(HashSet::new()),
    }

    let disabled_project_ids =
        crate::state::instances::commands::list_project_files(
            instance_id,
            state,
        )
        .await?
        .into_iter()
        .filter_map(|file| (!file.enabled).then_some(file.project_id?))
        .collect::<HashSet<_>>();
    match linked_pack(report, state, &metadata).await? {
        Some(old_pack) => {
            crate::api::pack::install_mrpack::remove_all_related_files(
                state,
                instance_id.to_string(),
                old_pack.file,
            )
            .await?;
        }
        None => {
            remove_pack_content_entries(instance_id, &metadata, state).await?;
            crate::api::pack::install_mrpack::remove_recorded_pack_files(
                state,
                instance_id,
                recorded_pack_paths(&metadata, state).await?,
            )
            .await?;
        }
    }

    Ok(disabled_project_ids)
}

async fn remove_pack_content_entries(
    instance_id: &str,
    metadata: &crate::state::InstanceMetadata,
    state: &Engine,
) -> crate::Result<()> {
    let entries = content_rows::get_content_entries(
        &metadata.applied_content_set.id,
        &state.pool,
    )
    .await?;
    let pack_file_ids = entries
        .into_iter()
        .filter(|entry| {
            matches!(
                entry.source_kind,
                ContentSourceKind::ImportedModpack
                    | ContentSourceKind::ModrinthModpack
            )
        })
        .filter_map(|entry| entry.file_id)
        .collect::<HashSet<_>>();
    for file in
        content_rows::get_instance_files(instance_id, &state.pool).await?
    {
        if pack_file_ids.contains(&file.id) {
            crate::state::instances::commands::remove_project(
                instance_id,
                &file.relative_path,
                state,
            )
            .await?;
        }
    }

    Ok(())
}

pub(crate) async fn restore_disabled_projects(
    instance_id: &str,
    disabled_project_ids: HashSet<String>,
    state: &Engine,
) -> crate::Result<()> {
    if disabled_project_ids.is_empty() {
        return Ok(());
    }

    for file in crate::state::instances::commands::list_project_files(
        instance_id,
        state,
    )
    .await?
    {
        if file.enabled
            && let Some(project_id) = &file.project_id
            && disabled_project_ids.contains(project_id)
        {
            crate::state::instances::commands::toggle_disable_project(
                instance_id,
                &file.relative_path,
                Some(false),
                state,
            )
            .await?;
        }
    }

    Ok(())
}

/// Whether a newly installed modpack may replace the instance's icon: true
/// when the instance has no icon or its icon came from its current modpack,
/// false when the user uploaded or generated it.
pub(crate) async fn instance_icon_is_replaceable(
    instance_id: &str,
    state: &Arc<Engine>,
) -> crate::Result<bool> {
    let metadata = instance_metadata(instance_id, state).await?;
    let Some(icon_path) = metadata.instance.icon_path.as_deref() else {
        return Ok(true);
    };
    if metadata.icon_config.is_some() {
        return Ok(false);
    }
    let Some(icon_name) = Path::new(icon_path).file_name() else {
        return Ok(false);
    };

    let mut pack_icons = Vec::new();
    if let Some(project_id) = linked_modpack_project_id(&metadata.link)
        && let Some(icon_url) = state
            .modrinth
            .project(project_id)
            .await
            .ok()
            .flatten()
            .and_then(|project| project.icon_url.flatten())
    {
        pack_icons.push(
            crate::api::instance::cache_remote_icon(state, &icon_url).await,
        );
    }
    let override_icon = state
        .directories
        .instances_dir()
        .join(&metadata.instance.path)
        .join("icon.png");
    if tokio::fs::try_exists(&override_icon).await.unwrap_or(false) {
        pack_icons.push(
            crate::api::instance::cache_icon_from_path(&override_icon, state)
                .await,
        );
    }

    Ok(pack_icons
        .into_iter()
        .filter_map(Result::ok)
        .any(|path| path.file_name() == Some(icon_name)))
}

fn linked_modpack_project_id(link: &InstanceLink) -> Option<&str> {
    match link {
        InstanceLink::ModrinthModpack { project_id, .. }
        | InstanceLink::ServerProjectModpack {
            content_project_id: project_id,
            ..
        } => Some(project_id),
        InstanceLink::ImportedModpack { project_id, .. }
        | InstanceLink::SharedInstance {
            modpack_project_id: project_id,
            ..
        } => project_id.as_deref(),
        InstanceLink::Unmanaged
        | InstanceLink::ServerProject { .. }
        | InstanceLink::ModrinthHosting { .. } => None,
    }
}

/// Boxes pack installation before its caller polls it.
#[inline(never)]
pub(crate) fn install_pack<'a>(
    report: &'a Report<'_>,
    location: CreatePackLocation,
    instance_id: String,
    reason: DownloadReason,
    keep_instance_icon: bool,
    state: &'a Engine,
    ignore_modpack_servers: bool,
    preserve_icon: bool,
) -> impl Future<Output = crate::Result<()>> + Send + 'a {
    diagnostics::install_step(report.id(), "install_pack", move || {
        install_pack_inner(
            report,
            location,
            instance_id,
            reason,
            keep_instance_icon,
            state,
            ignore_modpack_servers,
            preserve_icon,
        )
    })
}

async fn install_pack_inner(
    report: &Report<'_>,
    location: CreatePackLocation,
    instance_id: String,
    reason: DownloadReason,
    keep_instance_icon: bool,
    state: &Engine,
    ignore_modpack_servers: bool,
    preserve_icon: bool,
) -> crate::Result<()> {
    let reporter = report.reporter(state);
    reporter
        .update(
            InstallPhaseId::DownloadingPackFile,
            None,
            modpack_details(&location),
        )
        .await?;

    let kept_icon = if keep_instance_icon {
        crate::state::get_instance(&instance_id, &state.pool)
            .await?
            .and_then(|instance| instance.instance.icon_path)
            .map(PathBuf::from)
    } else {
        None
    };

    let mut create_pack = match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            icon_url,
        } => generate_pack_from_version_id_with_reporter(
            state,
            project_id,
            version_id,
            title,
            icon_url.filter(|_| !preserve_icon && kept_icon.is_none()),
            instance_id.clone(),
            reason,
            reporter.clone(),
        )
        .await?
        .ok_or_else(missing_pack_version_error)?,
        CreatePackLocation::FromFile { path } => {
            reporter
                .set_context(
                    InstallErrorContext::new("read local modpack file")
                        .source_path(path.display().to_string())
                        .build(),
                )
                .await?;
            generate_pack_from_file(state, path, instance_id.clone()).await?
        }
    };

    if kept_icon.is_some() {
        create_pack.description.icon = kept_icon;
    }

    diagnostics::install_step(report.id(), "install_mrpack_files", || {
        install_zipped_mrpack_files_with_reporter(
            state,
            create_pack,
            false,
            reason,
            reporter,
            ignore_modpack_servers,
            preserve_icon,
        )
    })
    .await?;

    Ok(())
}

async fn prepare_existing_rollback(
    job_id: Uuid,
    request: &InstallRequest,
    job_state: &mut InstallJobState,
    pool: &SqliteClient,
    instance_id: &str,
) -> crate::Result<()> {
    if job_state.rollback.is_some() {
        return Ok(());
    }

    tracing::info!(%job_id, instance_id, "Loading install rollback metadata");
    let instance =
        diagnostics::install_step(job_id, "load_rollback_metadata", || {
            crate::state::get_instance(instance_id, pool)
        })
        .await?
        .ok_or(ErrorKind::InputError(format!(
            "unknown instance {instance_id}"
        )))?;
    if instance.content_locked {
        bail!(ErrorKind::InputError(
            "content in quarantined instances cannot be changed".to_string(),
        ));
    }
    if matches!(request, InstallRequest::BulkUpdateContent { .. })
        && instance.instance.install_stage != InstanceInstallStage::Installed
    {
        bail!(ErrorKind::InputError(
            "this instance is not ready to update content".to_string(),
        ));
    }
    let install_stage = instance.instance.install_stage;
    set_display(
        job_state,
        instance.instance.name.clone(),
        instance.instance.icon_path.clone(),
    );
    job_state.rollback = Some(InstallRollbackState {
        instance,
        install_stage,
    });
    job_state.cleanup = InstallCleanup::RestoreExistingInstance {
        instance_id: instance_id.to_string(),
    };

    Ok(())
}

async fn prepare_update_backup(
    job_id: Uuid,
    request: &InstallRequest,
    shared_update: Option<&SharedInstanceInstallData>,
    job_state: &mut InstallJobState,
    state: &Engine,
) -> crate::Result<()> {
    super::control::checkpoint(job_id, &state.installs).await?;
    let report = Report::Job {
        id: job_id,
        state: &mut job_state.clone(),
    };
    let scoped_paths =
        update_backup_scope(&report, request, shared_update, state).await?;
    let rollback = job_state
        .rollback
        .as_ref()
        .context("instance update rollback state is missing")?;
    tracing::info!(
        %job_id,
        instance_id = %rollback.instance.instance.id,
        "Preparing install backup"
    );
    let owner = job_id.to_string();
    let staging_dir =
        diagnostics::install_step(job_id, "prepare_update_backup", || {
            recovery::prepare_instance_update_backup(
                &owner,
                &rollback.instance,
                scoped_paths,
                state,
            )
        })
        .await?;
    job_state.paths.staging_dir = Some(staging_dir);
    let record =
        store::update_state(job_id, job_state, &state.pool, &state.installs)
            .await?;
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;
    super::control::checkpoint(job_id, &state.installs).await
}

/// Instance-relative paths an update job can change, so its backup can leave out
/// everything else, such as worlds. `None` backs up the whole instance.
async fn update_backup_scope(
    report: &Report<'_>,
    request: &InstallRequest,
    shared_update: Option<&SharedInstanceInstallData>,
    state: &Engine,
) -> crate::Result<Option<Vec<String>>> {
    match request {
        InstallRequest::BulkUpdateContent { .. } => Ok(Some(content_folders())),
        InstallRequest::InstallPackToExistingInstance {
            instance_id,
            location,
            ..
        } => {
            let metadata = instance_metadata(instance_id, state).await?;
            pack_backup_scope(report, state, &metadata, location)
                .await
                .map(Some)
        }
        InstallRequest::UpdateSharedInstance { instance_id, .. } => {
            let data = shared_update
                .context("shared instance update data is missing")?;
            let metadata = instance_metadata(instance_id, state).await?;
            shared_update_backup_scope(report, state, &metadata, data)
                .await
                .map(Some)
        }
        _ => Ok(None),
    }
}

pub(crate) fn content_folders() -> Vec<String> {
    ProjectType::iterator()
        .map(|project_type| project_type.get_folder().to_string())
        .collect()
}

/// What installing `location` over the instance can change, for its backup: its content
/// folders, the files of the pack it follows and of the new one, and the synced options.
pub(crate) async fn pack_backup_scope(
    report: &Report<'_>,
    state: &Engine,
    metadata: &crate::state::InstanceMetadata,
    location: &CreatePackLocation,
) -> crate::Result<Vec<String>> {
    let mut paths = content_folders();
    match linked_pack(report, state, metadata).await? {
        Some(pack) => paths.extend(mrpack_instance_paths(&pack.file).await?),
        None => paths.extend(recorded_pack_paths(metadata, state).await?),
    }
    paths.extend(SYNCED_OPTION_FILES.map(str::to_string));
    let instance_id = &metadata.instance.id;
    paths.extend(
        pack_paths(report, state, instance_id, location.clone()).await?,
    );
    Ok(paths)
}

/// What a shared instance update can change, for its backup: its content folders and configs,
/// and when it applies the whole share, its pack's files and the synced options.
pub(crate) async fn shared_update_backup_scope(
    report: &Report<'_>,
    state: &Engine,
    metadata: &crate::state::InstanceMetadata,
    data: &SharedInstanceInstallData,
) -> crate::Result<Vec<String>> {
    let mut paths = content_folders();
    paths.push(crate::api::instance::CONFIG_DIRECTORY.to_string());
    paths.extend(
        data.external_files
            .iter()
            .filter(|file| {
                file.file_type == crate::api::instance::CONFIG_FILE_TYPE
            })
            .filter_map(|file| file.file_name.split('/').next())
            .map(str::to_string),
    );
    paths.sort_unstable();
    paths.dedup();
    if !shared_instance_update_requires_full_apply(metadata, data) {
        return Ok(paths);
    }
    paths.extend(SYNCED_OPTION_FILES.map(str::to_string));
    if let Some(pack) = data.modpack.clone().map(shared_instance_pack_location)
    {
        let id = &metadata.instance.id;
        paths.extend(pack_paths(report, state, id, pack).await?);
    }
    Ok(paths)
}

/// The instance paths `location`'s pack writes. The content store keeps the pack by hash, so
/// installing it afterwards reuses the download.
async fn pack_paths(
    report: &Report<'_>,
    state: &Engine,
    instance_id: &str,
    location: CreatePackLocation,
) -> crate::Result<Vec<String>> {
    let pack = match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            ..
        } => Box::pin(generate_pack_from_version_id_with_reporter(
            state,
            project_id,
            version_id,
            title,
            None,
            instance_id.to_owned(),
            DownloadReason::Modpack,
            report.reporter(state),
        ))
        .await?
        .ok_or_else(missing_pack_version_error)?,
        CreatePackLocation::FromFile { path } => {
            generate_pack_from_file(state, path, instance_id.to_owned()).await?
        }
    };
    mrpack_instance_paths(&pack.file).await
}

async fn instance_metadata(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<crate::state::InstanceMetadata> {
    crate::state::instances::commands::get_instance_metadata(
        instance_id,
        &state.pool,
    )
    .await?
    .ok_or_else(|| {
        crate::ErrorKind::InputError("Unknown instance".to_string()).into()
    })
}

async fn linked_pack(
    report: &Report<'_>,
    state: &Engine,
    metadata: &crate::state::InstanceMetadata,
) -> crate::Result<Option<CreatePack>> {
    let Some((project_id, version_id)) = linked_version(metadata) else {
        return Ok(None);
    };
    let pack = Box::pin(generate_pack_from_version_id_with_reporter(
        state,
        project_id.to_string(),
        version_id.to_string(),
        metadata.instance.name.clone(),
        None,
        metadata.instance.id.clone(),
        DownloadReason::Update,
        report.reporter(state),
    ))
    .await?;
    if pack.is_none() {
        tracing::warn!(
            install = report.id(),
            version_id,
            "Linked modpack version no longer exists on Modrinth"
        );
    }
    Ok(pack)
}

fn linked_version(
    metadata: &crate::state::InstanceMetadata,
) -> Option<(&str, &str)> {
    match &metadata.link {
        InstanceLink::ModrinthModpack {
            project_id,
            version_id,
        }
        | InstanceLink::ServerProjectModpack {
            content_project_id: project_id,
            content_version_id: version_id,
            ..
        } => Some((project_id, version_id)),
        _ => None,
    }
}

async fn recorded_pack_paths(
    metadata: &crate::state::InstanceMetadata,
    state: &Engine,
) -> crate::Result<Vec<String>> {
    let Some((_, version_id)) = linked_version(metadata) else {
        return Ok(Vec::new());
    };
    Ok(CachedEntry::get_modpack_files(
        version_id,
        &state.pool,
        &state.api_semaphore,
        &state.sessions,
    )
    .await?
    .map(|files| files.paths)
    .unwrap_or_default())
}

fn missing_pack_version_error() -> crate::Error {
    ErrorKind::InputError("invalid version ID specified".to_string()).into()
}

async fn lock_install_target(
    job_state: &InstallJobState,
    state: &Engine,
) -> crate::Result<()> {
    match &job_state.target {
        InstallTarget::NewInstance {
            instance_id: Some(instance_id),
        }
        | InstallTarget::ExistingInstance { instance_id } => {
            lock_instance(instance_id, state).await?;
        }
        InstallTarget::NewInstance { instance_id: None } => {}
    }

    Ok(())
}

pub(crate) async fn lock_instance(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<()> {
    let _content_lock = state.instance_locks.lock_content(instance_id).await;
    if crate::state::instance_has_running_process(instance_id, state).await? {
        bail!(ErrorKind::InputError(
            "stop this instance before installing or updating its content"
                .to_string(),
        ));
    }
    crate::state::instances::commands::set_instance_install_stage(
        instance_id,
        InstanceInstallStage::MinecraftInstalling,
        &state.pool,
    )
    .await?;
    emit_instance(&state.events, instance_id, InstancePayloadType::Edited)
        .await?;

    Ok(())
}

pub(super) async fn update_progress(
    job_id: Uuid,
    job_state: &mut InstallJobState,
    state: &Engine,
    phase: InstallPhaseId,
    details: InstallPhaseDetails,
) -> crate::Result<()> {
    super::control::checkpoint(job_id, &state.installs).await?;
    job_state.set_progress(phase, None, details);
    let record =
        store::update_state(job_id, job_state, &state.pool, &state.installs)
            .await?;
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;
    Ok(())
}

pub(super) async fn update_content_progress_with_bytes(
    job_id: Uuid,
    job_state: &mut InstallJobState,
    state: &Engine,
    current: u64,
    total: u64,
    bytes: Option<InstallProgressSecondary>,
) -> crate::Result<()> {
    super::control::checkpoint(job_id, &state.installs).await?;
    let phase_started =
        job_state.progress.phase != InstallPhaseId::DownloadingContent;
    job_state.progress.phase = InstallPhaseId::DownloadingContent;
    job_state.progress.progress = Some(InstallProgress {
        current,
        total,
        secondary: bytes,
    });
    job_state.progress.details = InstallPhaseDetails::Empty;
    if !phase_started
        && let Some(snapshot) =
            store::update_live_progress(job_id, job_state, &state.installs)
    {
        return emit_install_job(&state.events, &snapshot).await;
    }
    let record =
        store::update_state(job_id, job_state, &state.pool, &state.installs)
            .await?;
    emit_install_job(&state.events, &record.snapshot(&state.installs)).await?;
    Ok(())
}

/// Reports content progress without touching the database or waiting on
/// install controls.
///
/// Use this while concurrent content installs are in flight on the same task.
/// Those installs can be paused between `BEGIN IMMEDIATE` and `COMMIT`, so any
/// awaited database write here would wait on a write lock that only this task
/// can release, deadlocking until SQLite's busy timeout fails the job with
/// "database is locked". Waiting on a paused checkpoint here would likewise
/// keep that lock held for the whole pause. Persist the phase with
/// [`update_content_progress_with_bytes`] before starting the installs.
pub(super) async fn update_live_content_progress(
    job_id: Uuid,
    job_state: &mut InstallJobState,
    installs: &Installs,
    events: &EventSink,
    current: u64,
    total: u64,
    bytes: Option<InstallProgressSecondary>,
) -> crate::Result<()> {
    job_state.progress.phase = InstallPhaseId::DownloadingContent;
    job_state.progress.progress = Some(InstallProgress {
        current,
        total,
        secondary: bytes,
    });
    job_state.progress.details = InstallPhaseDetails::Empty;
    match store::update_live_progress(job_id, job_state, installs) {
        Some(snapshot) => emit_install_job(events, &snapshot).await,
        None => Ok(()),
    }
}

fn set_instance_id(job_state: &mut InstallJobState, instance_id: String) {
    job_state.target = match &job_state.target {
        InstallTarget::ExistingInstance { .. } => {
            InstallTarget::ExistingInstance {
                instance_id: instance_id.clone(),
            }
        }
        InstallTarget::NewInstance { .. } => InstallTarget::NewInstance {
            instance_id: Some(instance_id.clone()),
        },
    };
    job_state.cleanup = match &job_state.cleanup {
        InstallCleanup::RestoreExistingInstance { .. } => {
            InstallCleanup::RestoreExistingInstance { instance_id }
        }
        InstallCleanup::DeleteNewInstance { .. } => {
            InstallCleanup::DeleteNewInstance {
                instance_id: Some(instance_id),
            }
        }
    };
}

fn clear_deleted_new_instance_id(job_state: &mut InstallJobState) {
    if matches!(job_state.cleanup, InstallCleanup::DeleteNewInstance { .. }) {
        job_state.target = InstallTarget::NewInstance { instance_id: None };
        job_state.cleanup =
            InstallCleanup::DeleteNewInstance { instance_id: None };
    }
}

fn set_display(
    job_state: &mut InstallJobState,
    title: String,
    icon: Option<String>,
) {
    job_state.display = Some(InstallJobDisplay { title, icon });
}

fn set_initial_display(
    request: &InstallRequest,
    job_state: &mut InstallJobState,
) {
    let display = match request {
        InstallRequest::CreateModpackInstance { location, .. } => {
            match location {
                CreatePackLocation::FromVersionId {
                    title, icon_url, ..
                } => Some((title.clone(), icon_url.clone())),
                CreatePackLocation::FromFile { path } => {
                    Some((get_local_pack_instance(path).name, None))
                }
            }
        }
        _ => None,
    };

    if let Some((title, icon)) = display {
        set_display(job_state, title, icon);
    }
}

fn install_error_view(
    phase: InstallPhaseId,
    error: &crate::Error,
    context: Option<InstallErrorContext>,
) -> InstallErrorView {
    InstallErrorView::from_error(
        install_error_code(phase, error),
        phase,
        error,
        context,
    )
}

fn install_error_code(
    phase: InstallPhaseId,
    error: &crate::Error,
) -> &'static str {
    use InstallPhaseId::*;

    match error.downcast_ref::<ErrorKind>() {
        Some(ErrorKind::InputError(_) | ErrorKind::ContentStoreError(_)) => {
            match phase {
                PreparingInstance | Finalizing => "instance_error",
                ResolvingPack | DownloadingPackFile | ReadingPackManifest => {
                    "pack_error"
                }
                DownloadingContent => "content_error",
                ExtractingOverrides => "path_error",
                PreparingJava => "java_error",
                DownloadingMinecraft => "instance_error",
                RollingBack => "rollback_error",
                ResolvingMinecraft
                | ResolvingLoader
                | RunningLoaderProcessors => "launcher_error",
            }
        }
        Some(ErrorKind::LauncherError(_)) => match phase {
            RunningLoaderProcessors => "processor_error",
            PreparingJava => "java_error",
            ResolvingLoader => "loader_error",
            _ => "launcher_error",
        },
        _ => match (error_code(error), phase) {
            ("metadata_error", ResolvingLoader) => "loader_error",
            ("metadata_error", PreparingJava) => "java_error",
            (code, _) => code,
        },
    }
}

fn current_instance_id(job_state: &InstallJobState) -> Option<String> {
    match &job_state.target {
        InstallTarget::NewInstance { instance_id } => instance_id.clone(),
        InstallTarget::ExistingInstance { instance_id } => {
            Some(instance_id.clone())
        }
    }
}

pub(crate) fn modpack_details(
    location: &CreatePackLocation,
) -> InstallPhaseDetails {
    match location {
        CreatePackLocation::FromVersionId {
            project_id,
            version_id,
            title,
            ..
        } => InstallPhaseDetails::Modpack {
            project_id: Some(project_id.clone()),
            version_id: Some(version_id.clone()),
            title: Some(title.clone()),
        },
        CreatePackLocation::FromFile { .. } => InstallPhaseDetails::Modpack {
            project_id: None,
            version_id: None,
            title: None,
        },
    }
}
