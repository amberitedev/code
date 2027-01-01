/** Instances: list, read, edit, remove, and stop their game. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { IconConfig } from '../icons'
import { InstanceFileRpcs, InstanceIconRpcs, InstanceUploadRpcs } from './files'
import { InstanceLogRpcs } from './logs'
import { InstanceProcessRpcs } from './processes'
import {
	Forbidden,
	hostPath,
	InstanceKind,
	InstanceNotFound,
	ModLoader,
	Num,
	ReleaseChannel,
	Remote,
	SessionEnded,
} from './shared'
import { InstanceWorldRpcs } from './worlds'

export const InstanceInstallStage = Schema.Literals([
	'installed',
	'minecraftInstalling',
	'packInstalled',
	'packInstalling',
	'notInstalled',
])
export type InstanceInstallStage = typeof InstanceInstallStage.Type

const serverProjectLinks = {
	ServerProject: { projectId: Schema.String },
	/** A server project that points at a separate content project and version. */
	ServerProjectModpack: {
		serverProjectId: Schema.String,
		contentProjectId: Schema.String,
		contentVersionId: Schema.String,
	},
}

/** The links of an instance that plays a Modrinth server project. */
export const ServerProjectLink = Schema.TaggedUnion(serverProjectLinks)
export type ServerProjectLink = typeof ServerProjectLink.Type

/** Where the instance's content comes from, when it follows something. */
export const InstanceLink = Schema.TaggedUnion({
	ModrinthModpack: { projectId: Schema.String, versionId: Schema.String },
	...serverProjectLinks,
	ModrinthHosting: {
		serverId: Schema.String,
		instanceIds: Schema.Array(Schema.String),
		activeInstanceId: Schema.NullOr(Schema.String),
	},
	/** A modpack from a file, without a Modrinth project and version. */
	ImportedModpack: {
		projectId: Schema.NullOr(Schema.String),
		versionId: Schema.NullOr(Schema.String),
		name: Schema.NullOr(Schema.String),
		versionNumber: Schema.NullOr(Schema.String),
		filename: Schema.NullOr(Schema.String),
	},
	/** The modpack a shared instance installed. */
	SharedInstance: {
		modpackProjectId: Schema.NullOr(Schema.String),
		modpackVersionId: Schema.NullOr(Schema.String),
	},
})
export type InstanceLink = typeof InstanceLink.Type

export const SharedInstanceRole = Schema.Literals(['owner', 'member'])
export type SharedInstanceRole = typeof SharedInstanceRole.Type

export const ContentSetSyncStatus = Schema.Literals([
	'unknown',
	'upToDate',
	'updateAvailable',
	'applying',
	'stale',
	'notReady',
	'error',
])
export type ContentSetSyncStatus = typeof ContentSetSyncStatus.Type

/** The share an instance belongs to. */
export const SharedInstanceAttachment = Schema.Struct({
	id: Schema.String,
	role: SharedInstanceRole,
	managerId: Schema.NullOr(Schema.String),
	serverManagerName: Schema.NullOr(Schema.String),
	serverManagerIconUrl: Schema.NullOr(Schema.String),
	linkedUserId: Schema.NullOr(Schema.String),
	status: ContentSetSyncStatus,
	appliedVersion: Schema.NullOr(Num.i32),
	latestVersion: Schema.NullOr(Num.i32),
	restoredFromRemote: Schema.Boolean,
})
export type SharedInstanceAttachment = typeof SharedInstanceAttachment.Type

/** In MiB. */
export const MemorySettings = Schema.Struct({ maximum: Num.u32 })
export type MemorySettings = typeof MemorySettings.Type

export const WindowSize = Schema.Struct({ width: Num.u16, height: Num.u16 })
export type WindowSize = typeof WindowSize.Type

/** Commands run around the game. */
export const Hooks = Schema.Struct({
	preLaunch: Schema.NullOr(Schema.String),
	wrapper: Schema.NullOr(Schema.String),
	postExit: Schema.NullOr(Schema.String),
})
export type Hooks = typeof Hooks.Type

export const SandboxMode = Schema.Literals(['never', 'unrecognized', 'always'])
export type SandboxMode = typeof SandboxMode.Type

/** The instance's sandbox settings. Null follows the App's. */
export const SandboxOverrides = Schema.Struct({
	mode: Schema.NullOr(SandboxMode),
	allowNetwork: Schema.NullOr(Schema.Boolean),
	allowDownloads: Schema.NullOr(Schema.Boolean),
	allowDocuments: Schema.NullOr(Schema.Boolean),
	extraPaths: Schema.NullOr(Schema.Array(hostPath('omittedRemotely'))),
})
export type SandboxOverrides = typeof SandboxOverrides.Type

export const InstanceTabVisibility = Schema.Struct({
	files: Schema.Boolean,
	worlds: Schema.Boolean,
	screenshots: Schema.Boolean,
})
export type InstanceTabVisibility = typeof InstanceTabVisibility.Type

export const EnvironmentVariable = Schema.Struct({ name: Schema.String, value: Schema.String })
export type EnvironmentVariable = typeof EnvironmentVariable.Type

export const Instance = Schema.Struct({
	id: Schema.String,
	kind: InstanceKind,
	/** The instance's folder, relative to the instances folder. */
	path: Schema.String,
	installStage: InstanceInstallStage,
	name: Schema.String,
	iconPath: Schema.NullOr(hostPath('omittedRemotely')),
	iconConfig: Schema.NullOr(IconConfig),
	gameVersion: Schema.String,
	protocolVersion: Schema.NullOr(Num.u32),
	loader: ModLoader,
	loaderVersion: Schema.NullOr(Schema.String),
	link: Schema.NullOr(InstanceLink),
	sharedInstance: Schema.NullOr(SharedInstanceAttachment),
	quarantined: Schema.Boolean,
	launchBlocked: Schema.Boolean,
	contentLocked: Schema.Boolean,
	updateChannel: ReleaseChannel,
	created: Schema.DateTimeUtc,
	modified: Schema.DateTimeUtc,
	lastPlayed: Schema.NullOr(Schema.DateTimeUtc),
	/** Seconds played, sent to Modrinth already and not yet. */
	submittedTimePlayed: Num.u64,
	recentTimePlayed: Num.u64,
	javaPath: Schema.NullOr(hostPath('omittedRemotely')),
	extraLaunchArgs: Schema.NullOr(Schema.Array(Schema.String)),
	customEnvVars: Schema.NullOr(Schema.Array(EnvironmentVariable)),
	memory: Schema.NullOr(MemorySettings),
	forceFullscreen: Schema.NullOr(Schema.Boolean),
	gameResolution: Schema.NullOr(WindowSize),
	hooks: Hooks,
	sandbox: SandboxOverrides,
	visibleTabs: InstanceTabVisibility,
})
export type Instance = typeof Instance.Type

/**
 * The fields to change: a missing key stays. On a field that can be unset, `null` unsets it.
 */
export const InstanceUpdate = Schema.Struct({
	name: Schema.optionalKey(Schema.String),
	gameVersion: Schema.optionalKey(Schema.String),
	loader: Schema.optionalKey(ModLoader),
	loaderVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
	link: Schema.optionalKey(Schema.NullOr(InstanceLink)),
	updateChannel: Schema.optionalKey(ReleaseChannel),
	javaPath: Schema.optionalKey(Schema.NullOr(hostPath())),
	extraLaunchArgs: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
	customEnvVars: Schema.optionalKey(Schema.NullOr(Schema.Array(EnvironmentVariable))),
	memory: Schema.optionalKey(Schema.NullOr(MemorySettings)),
	forceFullscreen: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
	gameResolution: Schema.optionalKey(Schema.NullOr(WindowSize)),
	hooks: Schema.optionalKey(Hooks),
	sandbox: Schema.optionalKey(SandboxOverrides),
	visibleTabs: Schema.optionalKey(InstanceTabVisibility),
})
export type InstanceUpdate = typeof InstanceUpdate.Type

/** A link or an id the engine cannot read. */
export class InvalidId extends Schema.TaggedError<InvalidId>()('InvalidId', {
	value: Schema.String,
	/** What the id names, such as "Modrinth project id". */
	what: Schema.String,
}) {
	override get message(): string {
		return `${JSON.stringify(this.value)} is not a valid ${this.what}`
	}
}

/** Every instance call can be refused by the host's access check. */
const access = [SessionEnded, Forbidden, InstanceNotFound] as const

/**
 * Every call on one instance, whatever its kind. Areas still on `EngineError` live in their own
 * groups until they move here with their own errors. Each call fails only with its own errors;
 * anything else is a defect.
 */
export const InstanceRpcs = RpcGroup.make(
	/** Every instance the caller may view, the whole list now, then again after each change. */
	Rpc.make('WatchInstances', {
		success: Schema.Array(Instance),
		error: Schema.Union([SessionEnded, Forbidden]),
		stream: true,
	}).annotate(Remote, true),
	/** The instances among `ids` that exist and the caller may view. */
	Rpc.make('GetInstances', {
		payload: { ids: Schema.Array(Schema.String) },
		success: Schema.Array(Instance),
		error: Schema.Union([SessionEnded, Forbidden]),
	}),
	Rpc.make('GetInstance', {
		payload: { id: Schema.String },
		success: Instance,
		error: Schema.Union([...access]),
	}).annotate(Remote, true),
	/** Deletes the instance and its folder. */
	Rpc.make('RemoveInstance', { payload: { id: Schema.String }, error: Schema.Union([...access]) }),
	Rpc.make('EditInstance', {
		payload: { id: Schema.String, update: InstanceUpdate },
		error: Schema.Union([...access, InvalidId]),
	}),
	/**
	 * Asks the instance's running game to save its world and close, once. Only `force` ends it without
	 * that. A game that already exited is not an error.
	 */
	Rpc.make('StopInstance', {
		payload: { id: Schema.String, force: Schema.Boolean },
		error: Schema.Union([...access]),
	}),
	/** The Java major version the instance's game version and loader run on. */
	Rpc.make('GetRecommendedJavaVersion', {
		payload: { id: Schema.String },
		success: Num.u32,
		error: Schema.Union([...access]),
	}),
).merge(
	InstanceFileRpcs,
	InstanceUploadRpcs,
	InstanceIconRpcs,
	InstanceWorldRpcs,
	InstanceLogRpcs,
	InstanceProcessRpcs,
)
