/**
 * An instance's content: its mods, packs and plugins, and the modpack it follows. Answers are
 * Modrinth's app's own shapes, snake_case included, which Modrinth's UI reads.
 */
import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import {
	ContentType,
	ResolutionPreferences,
	ResolveContentPlan,
} from '../generated/modrinth-content-management'
import { InstallJobSnapshot } from './installs'
import {
	CacheBehaviour,
	ModrinthDependency,
	ModrinthLicense,
	ModrinthProject,
	ModrinthVersion,
} from './modrinth'
import { EngineError, ModLoader, Num, ProjectType, ReleaseChannel, Remote } from './shared'

export const ContentSourceKind = Schema.Literals([
	'local',
	'modrinth_modpack',
	'server_project',
	'modrinth_hosting',
	'imported_modpack',
	'shared_instance',
])
export type ContentSourceKind = typeof ContentSourceKind.Type

export const ContentFile = Schema.Struct({
	hash: Schema.String,
	file_name: Schema.String,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	size: Num.u64,
	metadata: Schema.NullOr(Schema.Struct({ project_id: Schema.String, version_id: Schema.String })),
	update_version_id: Schema.NullOr(Schema.String),
	project_type: ProjectType,
	source_kind: Schema.NullOr(ContentSourceKind),
})
export type ContentFile = typeof ContentFile.Type

export const VersionEnvironment = Schema.Literals([
	'client_and_server',
	'client_only',
	'client_only_server_optional',
	'singleplayer_only',
	'server_only',
	'server_only_client_optional',
	'dedicated_server_only',
	'client_or_server',
	'client_or_server_prefers_both',
	'unknown',
])

export const ContentItemOwner = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	type: Schema.Literals(['user', 'organization']),
})

/** Where an addon of a server runs. */
export const ServerSides = Schema.Struct({
	/** Off for the server alone: its file is `.disabled`, and players still get it. */
	disabled_server: Schema.Boolean,
	/** Off for players: the server runs it, and its share leaves it out. */
	disabled_player: Schema.Boolean,
	/** Someone set the sides by hand. */
	sides_unlocked: Schema.Boolean,
	/** A client-only file of the pack someone turned on for the server. */
	server_override: Schema.Boolean,
	/** False for a client-only file of the pack, which is never on the server's disk. */
	installed: Schema.Boolean,
})

export const ContentItem = Schema.Struct({
	file_name: Schema.String,
	file_path: Schema.String,
	id: Schema.String,
	size: Num.u64,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	project_type: ProjectType,
	project: Schema.NullOr(
		Schema.Struct({
			id: Schema.String,
			slug: Schema.NullOr(Schema.String),
			title: Schema.String,
			icon_url: Schema.NullOr(Schema.String),
			license: ModrinthLicense,
			categories: Schema.Array(Schema.String),
			additional_categories: Schema.Array(Schema.String),
		}),
	),
	version: Schema.NullOr(
		Schema.Struct({
			id: Schema.String,
			version_number: Schema.String,
			file_name: Schema.String,
			date_published: Schema.NullOr(Schema.String),
		}),
	),
	environment: Schema.NullOr(VersionEnvironment),
	owner: Schema.NullOr(ContentItemOwner),
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	date_added: Schema.NullOr(Schema.String),
	source_kind: Schema.NullOr(ContentSourceKind),
	embedded_metadata: Schema.NullOr(
		Schema.Struct({
			name: Schema.NullOr(Schema.String),
			version: Schema.NullOr(Schema.String),
			/** Left out by a Core: it is a path on the Core's machine. */
			icon_path: Schema.NullOr(Schema.String),
		}),
	),
	synced_pack: Schema.optionalKey(
		Schema.Struct({
			id: Schema.String,
			instance_ids: Schema.Array(Schema.String),
			update_pending: Schema.Boolean,
		}),
	),
	/** Where the addon runs, on a Core. */
	server: Schema.optionalKey(ServerSides),
})
export type ContentItem = typeof ContentItem.Type

export const LinkedModpackInfo = Schema.Struct({
	project: ModrinthProject,
	version: Schema.NullOr(ModrinthVersion),
	owner: Schema.NullOr(ContentItemOwner),
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	update_version: Schema.NullOr(ModrinthVersion),
})
export type LinkedModpackInfo = typeof LinkedModpackInfo.Type

export const InstanceInstallTarget = Schema.Struct({
	game_version: Schema.String,
	loader: Schema.String,
})

export const InstanceInstallCandidate = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	icon_path: Schema.NullOr(Schema.String),
	game_version: Schema.String,
	loader: ModLoader,
	update_channel: ReleaseChannel,
	installed: Schema.Boolean,
	compatible: Schema.Boolean,
})
export type InstanceInstallCandidate = typeof InstanceInstallCandidate.Type

export const PackExportCandidate = Schema.Struct({
	path: Schema.String,
	type: Schema.Literals(['directory', 'file']),
	size: Schema.optionalKey(Num.u64),
	modified: Schema.optionalKey(Num.u64),
	count: Schema.optionalKey(Num.u64),
	disabled: Schema.Boolean,
	defaultSelected: Schema.Boolean,
})
export type PackExportCandidate = typeof PackExportCandidate.Type

export const DownloadReason = Schema.Literals(['standalone', 'dependency', 'modpack', 'update'])

/** A server's side an addon can be turned off for. */
export const ContentSide = Schema.Literals(['server', 'player'])

const Instance = { instanceId: Schema.String }
const Cached = { instanceId: Schema.String, cacheBehaviour: Schema.optionalKey(CacheBehaviour) }
/** A content file's path in the instance, such as `mods/sodium.jar`. */
const Project = { instanceId: Schema.String, projectPath: Schema.String }

export const ContentRpcs = RpcGroup.make(
	/** The instance's content files, keyed by their path in the instance. */
	Rpc.make('ListInstanceProjects', {
		payload: Cached,
		success: Schema.Record(Schema.String, ContentFile),
		error: EngineError,
	}),
	Rpc.make('ListInstalledProjectIds', {
		payload: Instance,
		success: Schema.Array(Schema.String),
		error: EngineError,
	}),
	/** `false` when the instance's content cannot be read. */
	Rpc.make('CheckProjectInstalled', {
		payload: { ...Instance, projectId: Schema.String },
		success: Schema.Boolean,
		error: EngineError,
	}),
	/** Which instances could take the project, among the targets. */
	Rpc.make('ListInstallCandidates', {
		payload: {
			projectId: Schema.String,
			projectType: ProjectType,
			targets: Schema.Array(InstanceInstallTarget),
		},
		success: Schema.Array(InstanceInstallCandidate),
		error: EngineError,
	}),
	/** The content outside the linked modpack, sorted by name. */
	Rpc.make('ListContentItems', {
		payload: Cached,
		success: Schema.Array(ContentItem),
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('RefreshContentUpdates', { payload: Instance, error: EngineError }).annotate(
		Remote,
		true,
	),
	/** Indexes content files added or removed on disk. */
	Rpc.make('SyncContentFiles', { payload: Instance, error: EngineError }),
	Rpc.make('ListDependencyContentItems', {
		payload: {
			dependencies: Schema.Array(ModrinthDependency),
			cacheBehaviour: Schema.optionalKey(CacheBehaviour),
		},
		success: Schema.Array(ContentItem),
		error: EngineError,
	}),
	/** `null` when the instance follows no modpack. */
	Rpc.make('GetLinkedModpack', {
		payload: Cached,
		success: Schema.NullOr(LinkedModpackInfo),
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('ListLinkedModpackContent', {
		payload: Cached,
		success: Schema.Array(ContentItem),
		error: EngineError,
	}).annotate(Remote, true),
	/** How many files of each project type the linked modpack holds. */
	Rpc.make('CountLinkedModpackContent', {
		payload: Instance,
		success: Schema.Record(Schema.String, Num.u32),
		error: EngineError,
	}),
	/** Answers the new file's path. */
	Rpc.make('AddProjectFromVersion', {
		payload: {
			...Instance,
			versionId: Schema.String,
			reason: DownloadReason,
			dependentOnVersionId: Schema.NullOr(Schema.String),
		},
		success: Schema.String,
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('InstallProjectWithDependencies', {
		payload: {
			...Instance,
			projectId: Schema.String,
			versionId: Schema.NullOr(Schema.String),
			contentType: ContentType,
			selected: Schema.optionalKey(ResolutionPreferences),
		},
		success: ResolveContentPlan,
		error: EngineError,
	}).annotate(Remote, true),
	/** Answers the new file's path. */
	Rpc.make('UpdateProject', {
		payload: Project,
		success: Schema.String,
		error: EngineError,
	}).annotate(Remote, true),
	/** Answers the new file's path. */
	Rpc.make('SwitchProjectVersion', {
		payload: { ...Project, versionId: Schema.String },
		success: Schema.String,
		error: EngineError,
	}).annotate(Remote, true),
	/** Answers the file's path, which disabling renames. */
	Rpc.make('ToggleProject', {
		payload: {
			...Project,
			/** Flips the current state when null. */
			desiredEnabled: Schema.NullOr(Schema.Boolean),
		},
		success: Schema.String,
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('SetProjectLocked', {
		payload: { ...Project, locked: Schema.Boolean },
		error: EngineError,
	}),
	Rpc.make('RemoveProject', { payload: Project, error: EngineError }).annotate(Remote, true),
	/** Installs a Modrinth modpack version over the instance, which then follows it. */
	Rpc.make('InstallModpack', {
		payload: { ...Instance, projectId: Schema.String, versionId: Schema.String },
		success: InstallJobSnapshot,
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('UpdateModpackVersion', {
		payload: { ...Instance, versionId: Schema.String },
		success: InstallJobSnapshot,
		error: EngineError,
	}).annotate(Remote, true),
	/** Stops following the modpack. Its files stay. */
	Rpc.make('UnlinkModpack', { payload: Instance, error: EngineError }).annotate(Remote, true),
	Rpc.make('RepairModpack', {
		payload: Instance,
		success: InstallJobSnapshot,
		error: EngineError,
	}).annotate(Remote, true),
	/** The direct children of `parent`, the instance's folder when null, an mrpack export can hold. */
	Rpc.make('ListPackExportCandidates', {
		payload: { ...Instance, parent: Schema.NullOr(Schema.String) },
		success: Schema.Array(PackExportCandidate),
		error: EngineError,
	}),
	/** Turns an addon on or off for the server or for players. A Core's alone, as are the two below. */
	Rpc.make('SetSide', {
		payload: { ...Project, side: ContentSide, enabled: Schema.Boolean },
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('SetSidesUnlocked', {
		payload: { ...Project, unlocked: Schema.Boolean },
		error: EngineError,
	}).annotate(Remote, true),
	/** Installs the followed pack again, placing every file of it that is missing or changed. */
	Rpc.make('RepairContent', { payload: Instance, error: EngineError }).annotate(Remote, true),
)
