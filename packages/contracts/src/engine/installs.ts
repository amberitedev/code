/**
 * Install jobs: creating, importing, duplicating and updating instances, shared instances
 * included. Job shapes are Modrinth's app's own, snake_case included.
 */
import { Schema } from 'effect'
import { RpcGroup } from 'effect/rpc'

import { ModLoader, Num } from './shared'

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

export const InstallProgress = Schema.Struct({
	current: Num.u64,
	total: Num.u64,
	secondary: Schema.optionalKey(Schema.Struct({ current: Num.u64, total: Num.u64 })),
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
	source_path: Optional(Schema.String),
	target_path: Optional(Schema.String),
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
		Schema.Struct({ title: Schema.String, icon: Schema.NullOr(Schema.String) }),
	),
	error: Schema.NullOr(InstallErrorView),
	rollback_error: Schema.NullOr(InstallErrorView),
	created: Schema.String,
	modified: Schema.String,
	finished: Schema.NullOr(Schema.String),
})
export type InstallJobSnapshot = typeof InstallJobSnapshot.Type

export const InstallRpcs = RpcGroup.make()
