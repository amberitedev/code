import {
	type CreatePackLocation,
	type InstallCreateInstanceRequest,
	type InstallPostInstallEdit,
	launcherImport,
	localInstalls,
} from '@amberite/contracts/app'
import type { SharedIconConfig as IconConfig } from '@amberite/contracts/backend'
import {
	type ImportLauncherType,
	type InstallErrorView,
	type InstallJobSnapshot,
	type InstallJobStatus,
	installs,
} from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Data, Effect, Option, Stream } from 'effect'

export type {
	CreatePackLocation,
	InstallCreateInstanceRequest,
	InstallPostInstallEdit,
} from '@amberite/contracts/app'
export type {
	InstallJobSnapshot,
	InstallJobStatus,
	InstallPhaseId,
	InstallProgress,
	SharedInstanceHistoryEntry,
	SharedInstanceInstallPreview,
	SharedInstanceUpdateDiff,
	SharedInstanceUpdatePreview,
} from '@amberite/contracts/engine'

export type SharedInstanceUnavailableReason = 'deleted' | 'access_revoked' | 'quarantined'

const SHARED_INSTANCE_UNAVAILABLE_ERROR_CODES: Record<string, SharedInstanceUnavailableReason> = {
	shared_instance_deleted: 'deleted',
	shared_instance_access_revoked: 'access_revoked',
	shared_instance_quarantined: 'quarantined',
}
const SHARED_INSTANCES_API_ERROR_CODE = 'shared_instances_api_error'
const SHARED_INSTANCE_FILE_NOT_ALLOWED_ERROR_CODE = 'shared_instance_file_not_allowed'
const SHARED_INSTANCE_OWNER_BEHIND_ERROR_CODE = 'shared_instance_owner_behind'
const SHARED_INSTANCE_LIMIT_REACHED_ERROR_CODE = 'shared_instance_limit_reached'

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

export function isSharedInstanceUnavailableError(error: unknown) {
	return getSharedInstanceUnavailableReason(error) !== null
}

export function isSharedInstancesApiError(error: unknown) {
	return isRecord(error) && error.code === SHARED_INSTANCES_API_ERROR_CODE
}

export function isSharedInstanceFileNotAllowedError(error: unknown) {
	return isRecord(error) && error.code === SHARED_INSTANCE_FILE_NOT_ALLOWED_ERROR_CODE
}

export function isSharedInstanceOwnerBehindError(error: unknown) {
	return isRecord(error) && error.code === SHARED_INSTANCE_OWNER_BEHIND_ERROR_CODE
}

export function isSharedInstanceLimitReachedError(error: unknown) {
	return isRecord(error) && error.code === SHARED_INSTANCE_LIMIT_REACHED_ERROR_CODE
}

export function getSharedInstanceUnavailableReason(
	error: unknown,
): SharedInstanceUnavailableReason | null {
	if (!isRecord(error) || typeof error.code !== 'string') return null
	return SHARED_INSTANCE_UNAVAILABLE_ERROR_CODES[error.code] ?? null
}

export function getErrorMessage(error: unknown): string {
	if (typeof error === 'string') return error
	// The old client's `ApiCallError` carried its description as its message.
	if (error instanceof ApiCallError) return error.description || 'Unknown error'
	if (error instanceof Error) return error.message || 'Unknown error'
	if (isRecord(error) && typeof error.message === 'string') return error.message
	return 'Unknown error'
}

export const install_get_modpack_preview = (location: CreatePackLocation) =>
	Local.use((local) => local.call(localInstalls.previewModpack, { body: location }))

export const install_create_instance = (request: InstallCreateInstanceRequest) =>
	Local.use((local) => local.call(localInstalls.createInstance, { body: request }))

export const install_create_modpack_instance = (
	location: CreatePackLocation,
	postInstallEdit?: InstallPostInstallEdit | null,
) =>
	Local.use((local) =>
		local.call(localInstalls.createModpackInstance, {
			body: { location, ...(postInstallEdit !== undefined && { postInstallEdit }) },
		}),
	)

export const install_get_shared_instance_preview = (sharedInstanceId: string, name: string) =>
	Local.use((local) =>
		local.call(installs.GetSharedInstanceInstallPreview, {
			params: { id: sharedInstanceId },
			query: { name },
		}),
	)

export const install_get_shared_instance_invite_preview = (inviteId: string) =>
	Local.use((local) =>
		local.call(installs.GetSharedInstanceInvitePreview, { params: { id: inviteId } }),
	)

export const install_accept_shared_instance_invite = (sharedInstanceId: string, inviteId: string) =>
	Local.use((local) =>
		local.call(installs.AcceptSharedInstanceInvite, {
			params: { id: sharedInstanceId, invite_id: inviteId },
		}),
	)

export const install_accept_pending_shared_instance_invite = (sharedInstanceId: string) =>
	Local.use((local) =>
		local.call(installs.AcceptPendingSharedInstanceInvite, { params: { id: sharedInstanceId } }),
	)

export const install_get_shared_instance_update_preview = (instanceId: string) =>
	Local.use((local) =>
		local.call(installs.GetSharedInstanceUpdatePreview, { params: { id: instanceId } }),
	)

export const install_shared_instance = (
	sharedInstanceId: string,
	name: string,
	managerId?: string | null,
	serverManagerName?: string | null,
	serverManagerIconUrl?: string | null,
	instanceIconUrl?: string | null,
	instanceIconConfig?: IconConfig | null,
) =>
	Local.use((local) =>
		local.call(installs.InstallSharedInstance, {
			params: { id: sharedInstanceId },
			body: {
				name,
				manager_id: managerId ?? null,
				server_manager_name: serverManagerName ?? null,
				server_manager_icon_url: serverManagerIconUrl ?? null,
				instance_icon_url: instanceIconUrl ?? null,
				instance_icon_config: instanceIconConfig ?? null,
			},
		}),
	)

export const install_update_shared_instance = (instanceId: string) =>
	Local.use((local) => local.call(installs.UpdateSharedInstance, { params: { id: instanceId } }))

/** Owner only. Deletes a version from the share's history. The latest one stays. */
export const install_delete_shared_instance_version = (instanceId: string, version: number) =>
	Local.use((local) =>
		local.call(installs.DeleteSharedInstanceVersion, { params: { id: instanceId, version } }),
	)

export const install_get_shared_history_settings = () =>
	Local.use((local) => local.call(installs.GetSharedHistorySettings))

/** Keeps the newest `kept` versions of every share's history (all when null) and deletes the rest. */
export const install_set_shared_history_kept = (kept: number | null) =>
	Local.use((local) => local.call(installs.SetSharedHistoryKept, { body: { kept } }))

export const install_import_instance = (
	launcherType: ImportLauncherType,
	basePath: string,
	instanceFolder: string,
) =>
	Local.use((local) =>
		local.call(launcherImport.importInstance, {
			body: {
				launcher_type: launcherType,
				base_path: basePath,
				instance_folder: instanceFolder,
			},
		}),
	)

export const install_duplicate_instance = (sourceInstanceId: string) =>
	Local.use((local) => local.call(installs.DuplicateInstance, { params: { id: sourceInstanceId } }))

export const install_existing_instance = (instanceId: string, force: boolean) =>
	Local.use((local) =>
		local.call(installs.InstallInstance, { params: { id: instanceId }, body: { force } }),
	)

export const install_pack_to_existing_instance = (
	instanceId: string,
	location: CreatePackLocation,
	postInstallEdit?: InstallPostInstallEdit | null,
) =>
	Local.use((local) =>
		local.call(localInstalls.installPackToInstance, {
			params: { id: instanceId },
			body: { location, ...(postInstallEdit !== undefined && { postInstallEdit }) },
		}),
	)

export const install_job_list = (includeFinished: boolean) =>
	Local.use((local) =>
		local.call(installs.ListInstallJobs, { query: { include_finished: includeFinished } }),
	)

const install_job_get = (jobId: string) =>
	Local.use((local) => local.call(installs.GetInstallJob, { params: { id: jobId } }))

export const install_job_retry = (jobId: string) =>
	Local.use((local) => local.call(installs.RetryInstallJob, { params: { id: jobId } }))

export const install_job_cancel = (jobId: string) =>
	Local.use((local) => local.call(installs.CancelInstallJob, { params: { id: jobId } }))

export const install_job_pause = (jobId: string) =>
	Local.use((local) => local.call(installs.PauseInstallJob, { params: { id: jobId } }))

export const install_job_resume = (jobId: string) =>
	Local.use((local) => local.call(installs.ResumeInstallJob, { params: { id: jobId } }))

export const install_job_dismiss = (jobId: string) =>
	Local.use((local) => local.call(installs.DismissInstallJob, { params: { id: jobId } }))

/** The job's support report, and the finish time a paste of it is cached against. */
export const getInstallJobSupportDetails = (jobId: string) =>
	Local.use((local) => local.call(installs.GetInstallJobSupportDetails, { params: { id: jobId } }))

export const getInstallJobSupportPasteUrl = (jobId: string) =>
	Local.use((local) => local.call(installs.GetInstallJobSupportPasteUrl, { params: { id: jobId } }))

export const setInstallJobSupportPasteUrl = (
	jobId: string,
	url: string,
	finishedModified: number,
) =>
	Local.use((local) =>
		local.call(installs.SetInstallJobSupportPasteUrl, {
			params: { id: jobId },
			body: { url, finished_modified: finishedModified },
		}),
	)

export function installJobInstanceId(job: InstallJobSnapshot): string | null {
	return job.instance_id ?? job.target.instance_id ?? null
}

export function isInstallJobFinished(status: InstallJobStatus) {
	return (
		status === 'succeeded' ||
		status === 'failed' ||
		status === 'interrupted' ||
		status === 'canceled'
	)
}

/**
 * An install job that ended without succeeding. It carries the job's `code` and `message`, so the
 * error helpers above read it as they read the job's error.
 */
export class InstallJobFailed extends Data.TaggedError('InstallJobFailed')<{
	readonly job: InstallJobSnapshot
	readonly code: string
	readonly message: string
	readonly error: InstallErrorView | null
}> {}

const settleInstallJob = (job: InstallJobSnapshot) =>
	job.status === 'succeeded'
		? Effect.succeed(job)
		: Effect.fail(
				new InstallJobFailed({
					job,
					code: job.error?.code ?? job.status,
					message: job.error?.message ?? `Install job ${job.job_id} ${job.status}`,
					error: job.error,
				}),
			)

/**
 * The job once it finishes: succeeds when it succeeded, else fails with `InstallJobFailed`. It
 * listens before it reads the job, and reads it again on a resync, which may have lost its end.
 */
export const wait_for_install_job = (jobId: string) =>
	Effect.gen(function* () {
		const local = yield* Local
		const finished = yield* Stream.merge(
			local.events.on('install_job'),
			Stream.merge(Stream.make(undefined), local.events.on('resync')).pipe(
				Stream.mapEffect(() => install_job_get(jobId)),
			),
		).pipe(
			Stream.filter((job) => job.job_id === jobId && isInstallJobFinished(job.status)),
			Stream.runHead,
		)
		return yield* Option.match(finished, {
			onNone: () => Effect.die(new Error(`Install job ${jobId} events ended`)),
			onSome: settleInstallJob,
		})
	})
