/**
 * Install jobs: creating, importing, duplicating and updating instances, shared instances
 * included. Job shapes are Modrinth's app's own, snake_case included.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { IconConfig } from '@modrinth/content-management'
import { EngineError, hostPath, ModLoader, Num, Remote } from './shared'
import {
	SharedHistorySettings,
	SharedInstanceHistoryEntry,
	SharedInstanceInstallPreview,
	SharedInstanceInviteInstallPreview,
	SharedInstanceUpdatePreview,
} from './sharing'

export const InstallJobKind = Schema.Literals([
	'create_instance',
	'create_modpack_instance',
	'create_shared_instance',
	'import_instance',
	'duplicate_instance',
	'install_existing_instance',
	'install_pack_to_existing_instance',
	'update_shared_instance',
	'bulk_update_content',
])
export type InstallJobKind = typeof InstallJobKind.Type

export const InstallJobStatus = Schema.Literals([
	'queued',
	'running',
	'succeeded',
	'failed',
	'interrupted',
	'canceled',
])
export type InstallJobStatus = typeof InstallJobStatus.Type

export const InstallTarget = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('new_instance'),
		instance_id: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({ type: Schema.Literal('existing_instance'), instance_id: Schema.String }),
])
export type InstallTarget = typeof InstallTarget.Type

export const InstallPhaseId = Schema.Literals([
	'preparing_instance',
	'resolving_pack',
	'downloading_pack_file',
	'reading_pack_manifest',
	'downloading_content',
	'extracting_overrides',
	'resolving_minecraft',
	'resolving_loader',
	'preparing_java',
	'downloading_minecraft',
	'running_loader_processors',
	'finalizing',
	'rolling_back',
])
export type InstallPhaseId = typeof InstallPhaseId.Type

export const InstallProgressSecondary = Schema.Struct({ current: Num.u64, total: Num.u64 })

export const InstallProgress = Schema.Struct({
	current: Num.u64,
	total: Num.u64,
	secondary: Schema.optionalKey(InstallProgressSecondary),
})
export type InstallProgress = typeof InstallProgress.Type

export const InstallJavaStep = Schema.Literals([
	'resolving',
	'fetching_metadata',
	'downloading',
	'extracting',
	'validating',
])

export const ImportLauncherType = Schema.Literals([
	'MultiMC',
	'PrismLauncher',
	'ATLauncher',
	'GDLauncher',
	'Curseforge',
	'Unknown',
])
export type ImportLauncherType = typeof ImportLauncherType.Type

export const InstallPhaseDetails = Schema.Union([
	Schema.Struct({ type: Schema.Literal('empty') }),
	Schema.Struct({ type: Schema.Literal('instance'), name: Schema.String }),
	Schema.Struct({
		type: Schema.Literal('minecraft'),
		game_version: Schema.String,
		loader: ModLoader,
	}),
	Schema.Struct({ type: Schema.Literal('java'), major_version: Num.u32, step: InstallJavaStep }),
	Schema.Struct({
		type: Schema.Literal('modpack'),
		project_id: Schema.NullOr(Schema.String),
		version_id: Schema.NullOr(Schema.String),
		title: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('import'),
		launcher_type: ImportLauncherType,
		instance_folder: Schema.String,
	}),
])
export type InstallPhaseDetails = typeof InstallPhaseDetails.Type

const Optional = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema)

export const InstallErrorContext = Schema.Struct({
	operation: Schema.String,
	source_path: Optional(hostPath('omittedRemotely')),
	target_path: Optional(hostPath('omittedRemotely')),
	file_path: Optional(Schema.String),
	entry_path: Optional(Schema.String),
	urls: Schema.Array(Schema.String),
	expected_hash: Optional(Schema.String),
	expected_size: Optional(Num.u64),
	project_id: Optional(Schema.String),
	version_id: Optional(Schema.String),
	minecraft_version: Optional(Schema.String),
	loader: Optional(Schema.String),
	java_version: Optional(Num.u32),
	os: Optional(Schema.String),
	arch: Optional(Schema.String),
})

export const InstallApiErrorDetails = Schema.Struct({
	error: Schema.String,
	status: Optional(Num.u16),
	method: Optional(Schema.String),
	url: Optional(Schema.String),
	route: Optional(Schema.String),
})

export const InstallErrorView = Schema.Struct({
	code: Schema.String,
	phase: Optional(InstallPhaseId),
	message: Schema.String,
	api: Optional(InstallApiErrorDetails),
	context: Optional(InstallErrorContext),
})
export type InstallErrorView = typeof InstallErrorView.Type

export const InstallJobSnapshot = Schema.Struct({
	content_count: Schema.NullOr(Num.u32),
	job_id: Schema.String,
	instance_id: Schema.NullOr(Schema.String),
	kind: InstallJobKind,
	status: InstallJobStatus,
	paused: Schema.Boolean,
	canceling: Schema.Boolean,
	can_pause: Schema.Boolean,
	can_cancel: Schema.Boolean,
	target: InstallTarget,
	phase: InstallPhaseId,
	progress: Schema.NullOr(InstallProgress),
	details: InstallPhaseDetails,
	display: Schema.NullOr(
		// A Core keeps a URL, and leaves out a path.
		Schema.Struct({ title: Schema.String, icon: Schema.NullOr(hostPath('omittedRemotely')) }),
	),
	error: Schema.NullOr(InstallErrorView),
	rollback_error: Schema.NullOr(InstallErrorView),
	created: Schema.String,
	modified: Schema.String,
	finished: Schema.NullOr(Schema.String),
})
export type InstallJobSnapshot = typeof InstallJobSnapshot.Type

/** A plain-text report of a job, for a support request. */
export const InstallJobSupportDetails = Schema.Struct({
	details: Schema.String,
	finished_modified: Schema.NullOr(Num.i64),
})
export type InstallJobSupportDetails = typeof InstallJobSupportDetails.Type

const Instance = { instanceId: Schema.String }
const Job = { jobId: Schema.String }
const job = <P extends Schema.Struct.Fields>(payload: P) => ({
	payload,
	success: InstallJobSnapshot,
	error: EngineError,
})

export const InstallRpcs = RpcGroup.make(
	Rpc.make('InstallInstance', job({ ...Instance, force: Schema.Boolean })),
	Rpc.make('DuplicateInstance', job(Instance)),
	Rpc.make(
		'UpdateInstanceContent',
		job({
			...Instance,
			/** At least one. */
			selections: Schema.Array(
				Schema.Struct({ projectPath: Schema.String, versionId: Schema.String }),
			),
		}),
	).annotate(Remote, true),
	/** `null` when the instance follows no share. */
	Rpc.make('GetSharedInstanceUpdatePreview', {
		payload: Instance,
		success: Schema.NullOr(SharedInstanceUpdatePreview),
		error: EngineError,
	}),
	Rpc.make('UpdateSharedInstance', job(Instance)),
	/** The share's pushed versions, newest first. Empty for a member's instance. */
	Rpc.make('GetSharedInstanceHistory', {
		payload: Instance,
		success: Schema.Array(SharedInstanceHistoryEntry),
		error: EngineError,
	}).annotate(Remote, true),
	/** Puts the instance back to a version from its history, leaving it to push. */
	Rpc.make('RestoreSharedInstanceVersion', job({ ...Instance, version: Num.i32 })).annotate(
		Remote,
		true,
	),
	/** The latest version stays. */
	Rpc.make('DeleteSharedInstanceVersion', {
		payload: { ...Instance, version: Num.i32 },
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('GetSharedInstanceInstallPreview', {
		payload: {
			sharedInstanceId: Schema.String,
			/** The name the instance would get. */
			name: Schema.String,
		},
		success: SharedInstanceInstallPreview,
		error: EngineError,
	}),
	Rpc.make(
		'InstallSharedInstance',
		job({
			sharedInstanceId: Schema.String,
			name: Schema.String,
			managerId: Schema.NullOr(Schema.String),
			serverManagerName: Schema.NullOr(Schema.String),
			serverManagerIconUrl: Schema.NullOr(Schema.String),
			instanceIconUrl: Schema.NullOr(Schema.String),
			instanceIconConfig: Schema.NullOr(IconConfig),
		}),
	),
	/** Joins the share with the invite, unless the caller has access already. */
	Rpc.make('AcceptSharedInstanceInvite', {
		payload: { sharedInstanceId: Schema.String, inviteId: Schema.String },
		error: EngineError,
	}),
	/** Accepts the invite the share's owner sent the caller. */
	Rpc.make('AcceptPendingSharedInstanceInvite', {
		payload: { sharedInstanceId: Schema.String },
		error: EngineError,
	}),
	Rpc.make('GetSharedInstanceInvitePreview', {
		payload: { inviteId: Schema.String },
		success: SharedInstanceInviteInstallPreview,
		error: EngineError,
	}),
	Rpc.make('GetSharedHistorySettings', { success: SharedHistorySettings, error: EngineError }),
	/** Keeps the newest `kept` versions of every share's history, all when null, and deletes the rest. */
	Rpc.make('SetSharedHistoryKept', {
		payload: { kept: Schema.NullOr(Num.u64) },
		success: SharedHistorySettings,
		error: EngineError,
	}),
	/** The jobs whose instance the caller may view. */
	Rpc.make('ListInstallJobs', {
		payload: { includeFinished: Schema.Boolean },
		success: Schema.Array(InstallJobSnapshot),
		error: EngineError,
	}).annotate(Remote, true),
	/**
	 * The caller's unfinished jobs, then each job as it changes. Not `Remote`: a stream checks its
	 * session once, while a Core's `/events` closes when the session ends.
	 */
	Rpc.make('WatchInstallJobs', {
		success: InstallJobSnapshot,
		error: EngineError,
		stream: true,
	}),
	Rpc.make('GetInstallJob', job(Job)),
	Rpc.make('RetryInstallJob', job(Job)),
	Rpc.make('PauseInstallJob', job(Job)),
	Rpc.make('ResumeInstallJob', job(Job)),
	Rpc.make('CancelInstallJob', job(Job)),
	/** Hides a finished job from the list. */
	Rpc.make('DismissInstallJob', { payload: Job, error: EngineError }),
	Rpc.make('GetInstallJobSupportDetails', {
		payload: Job,
		success: InstallJobSupportDetails,
		error: EngineError,
	}),
	/** The paste of the finished job's report: null until one is saved, or after the job reruns. */
	Rpc.make('GetInstallJobSupportPasteUrl', {
		payload: Job,
		success: Schema.NullOr(Schema.String),
		error: EngineError,
	}),
	/** Ignored unless the job is still the finished run `finishedModified` names. */
	Rpc.make('SetInstallJobSupportPasteUrl', {
		payload: { ...Job, url: Schema.String, finishedModified: Num.i64 },
		error: EngineError,
	}),
)
