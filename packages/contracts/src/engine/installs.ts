/**
 * What an install reports, which the workflows' rows carry, and the share calls around installing
 * and updating shared instances. Phase shapes are Modrinth's app's own, snake_case included.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError, hostPath, ModLoader, Num, Remote } from './shared'
import {
	SharedHistorySettings,
	SharedInstanceHistoryEntry,
	SharedInstanceInstallPreview,
	SharedInstanceInviteInstallPreview,
	SharedInstanceUpdatePreview,
} from './sharing'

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

const Instance = { instanceId: Schema.String }

/** What Modrinth doesn't know of an `.mrpack` file, read before installing it. */
export const ModpackFilePreview = Schema.Struct({
	name: Schema.String,
	/** Modrinth has no version with this file. */
	unknownFile: Schema.Boolean,
	/** The files the pack downloads from outside Modrinth. */
	externalFiles: Schema.Array(Schema.String),
})
export type ModpackFilePreview = typeof ModpackFilePreview.Type

export const InstallRpcs = RpcGroup.make(
	/** Again each time the share changes. `null` when the instance follows no share. */
	Rpc.make('WatchSharedInstanceUpdatePreview', {
		payload: Instance,
		success: Schema.NullOr(SharedInstanceUpdatePreview),
		error: EngineError,
		stream: true,
	}),
	/**
	 * The share's pushed versions, newest first, again each time the share changes. Empty for a
	 * member's instance.
	 */
	Rpc.make('WatchSharedInstanceHistory', {
		payload: Instance,
		success: Schema.Array(SharedInstanceHistoryEntry),
		error: EngineError,
		stream: true,
	}).annotate(Remote, true),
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
	Rpc.make('PreviewModpackFile', {
		payload: { path: hostPath() },
		success: ModpackFilePreview,
		error: EngineError,
	}),
	Rpc.make('GetSharedHistorySettings', { success: SharedHistorySettings, error: EngineError }),
	/** Keeps the newest `kept` versions of every share's history, all when null, and deletes the rest. */
	Rpc.make('SetSharedHistoryKept', {
		payload: { kept: Schema.NullOr(Num.u64) },
		success: SharedHistorySettings,
		error: EngineError,
	}),
)
