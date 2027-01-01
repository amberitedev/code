/**
 * An instance's content: its mods, packs and plugins, and the modpack it follows. Answers are
 * Modrinth's app's own shapes, snake_case included, which Modrinth's UI reads.
 */
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import * as Modrinth from '../modrinth'
import { FileBusy, InvalidPath } from './files'
import {
	Forbidden,
	hostPath,
	InstanceNotFound,
	ModLoader,
	NotForThisKind,
	Num,
	ProjectType,
	ReleaseChannel,
	Remote,
	SessionEnded,
} from './shared'
import { EarlierInstallFailed } from './workflows'

/** What a project is installed as. */
export const ContentType = Schema.Literals([
	'mod',
	'plugin',
	'datapack',
	'resourcepack',
	'shader',
	'modpack',
])
export type ContentType = typeof ContentType.Type

const Names = Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])))

/** The versions to prefer when installing a project. An empty list leaves it to the instance. */
export const ResolutionPreferences = Schema.Struct({ game_versions: Names, loaders: Names })
export type ResolutionPreferences = typeof ResolutionPreferences.Type

export const ResolvedContent = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.String,
	dependent_on_version_id: Schema.NullOr(Schema.String),
})
export type ResolvedContent = typeof ResolvedContent.Type

export const SkippedReason = Schema.Literals([
	'already_installed',
	'duplicate_project',
	'conflicting_dependency',
	'no_compatible_version',
	'missing_version',
	'quilt_fabric_api',
])
export type SkippedReason = typeof SkippedReason.Type

export const SkippedContent = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.NullOr(Schema.String),
	dependent_on_version_id: Schema.NullOr(Schema.String),
	reason: SkippedReason,
})
export type SkippedContent = typeof SkippedContent.Type

/** What installing a project installs: its version, the dependencies it needs, and those left out. */
export const ResolveContentPlan = Schema.Struct({
	primary: ResolvedContent,
	dependencies: Schema.Array(ResolvedContent),
	skipped: Schema.Array(SkippedContent),
})
export type ResolveContentPlan = typeof ResolveContentPlan.Type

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

export const ContentOwnerType = Schema.Literals(['user', 'organization'])

export const ContentItemOwner = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	type: ContentOwnerType,
})

export const ContentItemProject = Schema.Struct({
	id: Schema.String,
	slug: Schema.NullOr(Schema.String),
	title: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
	license: Modrinth.License,
	categories: Schema.Array(Schema.String),
	additional_categories: Schema.Array(Schema.String),
})

export const ContentItemVersion = Schema.Struct({
	id: Schema.String,
	version_number: Schema.String,
	file_name: Schema.String,
	date_published: Schema.NullOr(Schema.String),
})

/** What Modrinth says about a content file. Null for what is not known. */
export const ContentNames = Schema.Struct({
	project: Schema.NullOr(ContentItemProject),
	version: Schema.NullOr(ContentItemVersion),
	environment: Schema.NullOr(Modrinth.Environment),
	owner: Schema.NullOr(ContentItemOwner),
})
export type ContentNames = typeof ContentNames.Type

/** Where an addon of a server runs. */
export const ServerSides = Schema.Struct({
	/** Off for the server: its file is `.disabled`, and players get it while the addon is on. */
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

/** What a content file says of itself, for a file Modrinth does not know. */
export const EmbeddedMetadata = Schema.Struct({
	name: Schema.NullOr(Schema.String),
	version: Schema.NullOr(Schema.String),
	icon_path: Schema.NullOr(hostPath('omittedRemotely')),
})

/** The App's synced pack a content file is placed by. */
export const SyncedPack = Schema.Struct({
	id: Schema.String,
	instance_ids: Schema.Array(Schema.String),
	update_pending: Schema.Boolean,
})

/**
 * A content file of an instance, as its live list sends it: what the instance knows of the file,
 * by Modrinth ids. The screen asks Modrinth for its names, and shows `saved` until it answers.
 */
export const ContentRow = Schema.Struct({
	/** From the instance's folder, the same whether the file is on or off. The row's id. */
	path: Schema.String,
	file_name: Schema.String,
	hash: Schema.String,
	size: Num.u64,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	project_type: ProjectType,
	project_id: Schema.NullOr(Schema.String),
	version_id: Schema.NullOr(Schema.String),
	/** The newer version Modrinth offered when updates were last checked. */
	update_version_id: Schema.NullOr(Schema.String),
	/** When the file last changed on disk. */
	modified: Schema.NullOr(Schema.String),
	source_kind: Schema.NullOr(ContentSourceKind),
	embedded_metadata: Schema.NullOr(EmbeddedMetadata),
	/** Its names as the engine last saved them, so it also has them offline. */
	saved: Schema.optionalKey(ContentNames),
	synced_pack: Schema.optionalKey(SyncedPack),
	/** Where the addon runs, on a Core. */
	server: Schema.optionalKey(ServerSides),
})
export type ContentRow = typeof ContentRow.Type

export const ContentItem = Schema.Struct({
	file_name: Schema.String,
	file_path: Schema.String,
	id: Schema.String,
	size: Num.u64,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	project_type: ProjectType,
	...ContentNames.fields,
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	date_added: Schema.NullOr(Schema.String),
	source_kind: Schema.NullOr(ContentSourceKind),
	embedded_metadata: Schema.NullOr(EmbeddedMetadata),
	synced_pack: Schema.optionalKey(SyncedPack),
	/** Where the addon runs, on a Core. */
	server: Schema.optionalKey(ServerSides),
})
export type ContentItem = typeof ContentItem.Type

export const LinkedModpackInfo = Schema.Struct({
	project: Modrinth.Project,
	version: Schema.NullOr(Modrinth.Version),
	owner: Schema.NullOr(ContentItemOwner),
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	update_version: Schema.NullOr(Modrinth.Version),
})
export type LinkedModpackInfo = typeof LinkedModpackInfo.Type

/**
 * How an instance's content reads as text: `detailed` groups every file with its version and hash,
 * the others are one line per project or file.
 */
export const ContentListFormat = Schema.Literals([
	'detailed',
	'names',
	'fileNames',
	'urls',
	'markdown',
])
export type ContentListFormat = typeof ContentListFormat.Type

export const InstanceInstallTarget = Schema.Struct({
	game_version: Schema.String,
	loader: Schema.String,
})

export const InstanceInstallCandidate = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	icon_path: Schema.NullOr(hostPath()),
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

// A path in these errors is the one the caller sent, from the instance's folder.

export const ContentLockReason = Schema.Literals(['quarantined', 'installing'])
export type ContentLockReason = typeof ContentLockReason.Type

/** The instance's content cannot change: it is quarantined, or still installing. */
export class ContentLocked extends Schema.TaggedError<ContentLocked>()('ContentLocked', {
	reason: ContentLockReason,
}) {
	override get message(): string {
		return this.reason === 'quarantined'
			? 'Content in a quarantined instance cannot be changed.'
			: 'Content cannot be changed while the instance is installing or updating.'
	}
}

/** The instance has no such content file. */
export class ContentNotFound extends Schema.TaggedError<ContentNotFound>()('ContentNotFound', {
	path: Schema.String,
}) {
	override get message(): string {
		return `There is no content at ${this.path}. Refresh the Content tab and try again.`
	}
}

/** A shared instance's owner decides this file, so a member cannot change it. */
export class ManagedBySharedInstance extends Schema.TaggedError<ManagedBySharedInstance>()(
	'ManagedBySharedInstance',
	{ path: Schema.String },
) {
	override get message(): string {
		return `${this.path} comes from the shared instance, so only its owner can change it.`
	}
}

/** The file is frozen, so it keeps its version until it is unfrozen. */
export class ProjectFrozen extends Schema.TaggedError<ProjectFrozen>()('ProjectFrozen', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} is frozen. Unfreeze it to change its version.`
	}
}

/** Modrinth has no newer version of the file, or does not know the file. */
export class NoUpdate extends Schema.TaggedError<NoUpdate>()('NoUpdate', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} has no update.`
	}
}

/** The file changed or went missing outside Amberite, so it needs repair or a fresh import first. */
export class ContentDamaged extends Schema.TaggedError<ContentDamaged>()('ContentDamaged', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} was changed or lost outside Amberite. Repair or re-import it first.`
	}
}

/** The instance follows no modpack the call could install again. */
export class FollowsNoPack extends Schema.TaggedError<FollowsNoPack>()('FollowsNoPack', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'This instance does not follow a modpack.'
	}
}

/** The server follows a shared instance, which takes its addons' sides from the share's owner. */
export class FollowsSharedInstance extends Schema.TaggedError<FollowsSharedInstance>()(
	'FollowsSharedInstance',
	{ instanceId: Schema.String },
) {
	override get message(): string {
		return 'This server follows an instance, which its owner shares.'
	}
}

/** The path is not a file directly in a content folder, such as `mods` or `plugins`. */
export class NotAnAddon extends Schema.TaggedError<NotAnAddon>()('NotAnAddon', {
	path: Schema.String,
}) {
	override get message(): string {
		return `${this.path} is not an addon.`
	}
}

/** Modrinth, or its files, could not be reached. */
export class ModrinthUnavailable extends Schema.TaggedError<ModrinthUnavailable>()(
	'ModrinthUnavailable',
	{ cause: Schema.Defect() },
) {
	override get message(): string {
		return 'Modrinth could not be reached. Check the connection and try again.'
	}
}

/** The project, or a dependency of it, has no version for the instance's game version and loader. */
export class NoCompatibleVersion extends Schema.TaggedError<NoCompatibleVersion>()(
	'NoCompatibleVersion',
	{ projectId: Schema.String },
) {
	override get message(): string {
		return `Project ${this.projectId} has no version for this instance.`
	}
}

/**
 * A group the user sorts one kind of an instance's content into. An item is in one group at most.
 * Its key is `project:<project id>`, or `file:<file name>` without `.disabled` for a file Modrinth
 * does not know, so it stays in its group when it is updated or turned off. A key may name content
 * that is gone.
 */
export const ContentGroup = Schema.Struct({
	id: Schema.String,
	projectType: ProjectType,
	name: Schema.String,
	itemKeys: Schema.Array(Schema.String),
})
export type ContentGroup = typeof ContentGroup.Type

/** A content group call that changed nothing, such as an empty name. `reason` is for the user. */
export class ContentGroupRefused extends Schema.TaggedError<ContentGroupRefused>()(
	'ContentGroupRefused',
	{ reason: Schema.String },
) {
	override get message(): string {
		return this.reason
	}
}

const access = [SessionEnded, Forbidden, InstanceNotFound] as const
const host = [SessionEnded, Forbidden] as const
/** What a call that changes an instance's content fails with when the content is not open to change. */
const change = [...access, ContentLocked] as const

const Instance = { instanceId: Schema.String }
/** A content file's path in the instance, such as `mods/sodium.jar`. */
const Project = { instanceId: Schema.String, projectPath: Schema.String }
const Group = { instanceId: Schema.String, groupId: Schema.String }

export const ContentRpcs = RpcGroup.make(
	/** The instance's content files, keyed by their path in the instance. */
	Rpc.make('ListInstanceProjects', {
		payload: Instance,
		success: Schema.Record(Schema.String, ContentFile),
		error: Schema.Union([...access]),
	}),
	Rpc.make('ListInstalledProjectIds', {
		payload: Instance,
		success: Schema.Array(Schema.String),
		error: Schema.Union([...access]),
	}),
	/** `false` when the instance's content cannot be read. */
	Rpc.make('CheckProjectInstalled', {
		payload: { ...Instance, projectId: Schema.String },
		success: Schema.Boolean,
		error: Schema.Union([...access]),
	}),
	/** Which instances could take the project, among the targets. */
	Rpc.make('ListInstallCandidates', {
		payload: {
			projectId: Schema.String,
			projectType: ProjectType,
			targets: Schema.Array(InstanceInstallTarget),
		},
		success: Schema.Array(InstanceInstallCandidate),
		error: Schema.Union([...host]),
	}),
	/** The content outside the linked modpack, the whole list now, then again after each change. */
	Rpc.make('WatchContent', {
		payload: Instance,
		success: Schema.Array(ContentRow),
		error: Schema.Union([...access]),
		stream: true,
	}).annotate(Remote, true),
	Rpc.make('RefreshContentUpdates', {
		payload: Instance,
		error: Schema.Union([...access, ModrinthUnavailable]),
	}).annotate(Remote, true),
	/** Indexes content files added or removed on disk. */
	Rpc.make('SyncContentFiles', { payload: Instance, error: Schema.Union([...access]) }),
	Rpc.make('ListDependencyContentItems', {
		payload: { dependencies: Schema.Array(Modrinth.Dependency) },
		success: Schema.Array(ContentItem),
		error: Schema.Union([...host]),
	}),
	/** `null` when the instance follows no modpack. */
	Rpc.make('GetLinkedModpack', {
		payload: Instance,
		success: Schema.NullOr(LinkedModpackInfo),
		error: Schema.Union([...access, Modrinth.ProjectNotFound, ModrinthUnavailable]),
	}).annotate(Remote, true),
	Rpc.make('ListLinkedModpackContent', {
		payload: Instance,
		success: Schema.Array(ContentItem),
		error: Schema.Union([...access]),
	}).annotate(Remote, true),
	/** Everything installed in the instance, its modpack's files included, as text to share. */
	Rpc.make('GetContentList', {
		payload: { ...Instance, format: ContentListFormat },
		success: Schema.String,
		error: Schema.Union([...access]),
	}),
	/** How many files of each project type the linked modpack holds. */
	Rpc.make('CountLinkedModpackContent', {
		payload: Instance,
		success: Schema.Record(Schema.String, Num.u32),
		error: Schema.Union([...access]),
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
		error: Schema.Union([...change, ModrinthUnavailable, Modrinth.VersionNotFound]),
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
		error: Schema.Union([
			...change,
			ModrinthUnavailable,
			Modrinth.ProjectNotFound,
			Modrinth.VersionNotFound,
			NoCompatibleVersion,
		]),
	}).annotate(Remote, true),
	/** Answers the new file's path. */
	Rpc.make('UpdateProject', {
		payload: Project,
		success: Schema.String,
		error: Schema.Union([
			...change,
			ModrinthUnavailable,
			InvalidPath,
			ManagedBySharedInstance,
			ProjectFrozen,
			NoUpdate,
			Modrinth.VersionNotFound,
			FileBusy,
		]),
	}).annotate(Remote, true),
	/** Answers the new file's path. */
	Rpc.make('SwitchProjectVersion', {
		payload: { ...Project, versionId: Schema.String },
		success: Schema.String,
		error: Schema.Union([
			...change,
			ModrinthUnavailable,
			InvalidPath,
			ManagedBySharedInstance,
			ProjectFrozen,
			Modrinth.VersionNotFound,
			FileBusy,
		]),
	}).annotate(Remote, true),
	/** Answers the file's path, which disabling renames. */
	Rpc.make('ToggleProject', {
		payload: {
			...Project,
			/** Flips the current state when null. */
			desiredEnabled: Schema.NullOr(Schema.Boolean),
		},
		success: Schema.String,
		error: Schema.Union([
			...change,
			InvalidPath,
			ManagedBySharedInstance,
			ContentNotFound,
			ContentDamaged,
			FileBusy,
		]),
	}).annotate(Remote, true),
	Rpc.make('SetProjectLocked', {
		payload: { ...Project, locked: Schema.Boolean },
		error: Schema.Union([...change, InvalidPath, ManagedBySharedInstance, ContentNotFound]),
	}).annotate(Remote, true),
	Rpc.make('RemoveProject', {
		payload: Project,
		error: Schema.Union([
			...change,
			InvalidPath,
			ManagedBySharedInstance,
			ContentNotFound,
			ContentDamaged,
			FileBusy,
		]),
	}).annotate(Remote, true),
	/** Stops following the modpack. Its files stay. */
	Rpc.make('UnlinkModpack', { payload: Instance, error: Schema.Union([...access]) }).annotate(
		Remote,
		true,
	),
	/** The direct children of `parent`, the instance's folder when null, an mrpack export can hold. */
	Rpc.make('ListPackExportCandidates', {
		payload: { ...Instance, parent: Schema.NullOr(Schema.String) },
		success: Schema.Array(PackExportCandidate),
		error: Schema.Union([...access, InvalidPath]),
	}),
	/** Turns an addon on or off for the server or for players. A Core's alone, as are the two below. */
	Rpc.make('SetSide', {
		payload: { ...Project, side: ContentSide, enabled: Schema.Boolean },
		error: Schema.Union([
			...access,
			NotForThisKind,
			InvalidPath,
			NotAnAddon,
			ContentNotFound,
			FollowsSharedInstance,
		]),
	}).annotate(Remote, true),
	Rpc.make('SetSidesUnlocked', {
		payload: { ...Project, unlocked: Schema.Boolean },
		error: Schema.Union([
			...access,
			NotForThisKind,
			InvalidPath,
			NotAnAddon,
			ContentNotFound,
			FollowsSharedInstance,
		]),
	}).annotate(Remote, true),
	/** Installs the followed pack again, placing every file of it that is missing or changed. */
	Rpc.make('RepairContent', {
		payload: Instance,
		error: Schema.Union([
			...access,
			ModrinthUnavailable,
			NotForThisKind,
			FollowsNoPack,
			EarlierInstallFailed,
		]),
	}).annotate(Remote, true),
	/** The instance's content groups in the order they are shown, now and after each change. */
	Rpc.make('WatchContentGroups', {
		payload: Instance,
		success: Schema.Array(ContentGroup),
		error: Schema.Union([...access]),
		stream: true,
	}).annotate(Remote, true),
	/** A new group, first among its kind, holding the items given. */
	Rpc.make('CreateContentGroup', {
		payload: {
			...Instance,
			projectType: ProjectType,
			name: Schema.String,
			itemKeys: Schema.Array(Schema.String),
		},
		success: ContentGroup,
		error: Schema.Union([...access, ContentGroupRefused]),
	}).annotate(Remote, true),
	Rpc.make('RenameContentGroup', {
		payload: { ...Group, name: Schema.String },
		error: Schema.Union([...access, ContentGroupRefused]),
	}).annotate(Remote, true),
	/** Its items stay, in no group. */
	Rpc.make('DeleteContentGroup', {
		payload: Group,
		error: Schema.Union([...access, ContentGroupRefused]),
	}).annotate(Remote, true),
	/** Orders the groups of one kind. `groupIds` names each of them once. */
	Rpc.make('OrderContentGroups', {
		payload: { ...Instance, projectType: ProjectType, groupIds: Schema.Array(Schema.String) },
		error: Schema.Union([...access, ContentGroupRefused]),
	}).annotate(Remote, true),
	/** Puts the items in the group, or in none when `groupId` is null. */
	Rpc.make('SetContentGroup', {
		payload: {
			...Instance,
			projectType: ProjectType,
			itemKeys: Schema.Array(Schema.String),
			groupId: Schema.NullOr(Schema.String),
		},
		error: Schema.Union([...access, ContentGroupRefused]),
	}).annotate(Remote, true),
)
