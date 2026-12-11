/** Sharing an instance through Amberite's backend: its share's members, invites and versions. */
import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import { IconConfig } from '../generated/modrinth-content-management'
import { SharedInstanceAttachment } from './instances'
import { EngineError, ModLoader, Num } from './shared'

export const SharedInstanceUser = Schema.Struct({
	id: Schema.String,
	joined_at: Schema.NullOr(Schema.DateTimeUtc),
	join_type: Schema.Literals(['owner', 'invite', 'link']),
	last_played: Schema.NullOr(Schema.DateTimeUtc),
})

/** Empty when the instance has no share. */
export const SharedInstanceUsers = Schema.Struct({
	user_ids: Schema.Array(Schema.String),
	users: Schema.Array(SharedInstanceUser),
	tokens: Num.i32,
})
export type SharedInstanceUsers = typeof SharedInstanceUsers.Type

export const SharedInstanceUpdateDiff = Schema.Struct({
	type: Schema.Literals([
		'added',
		'removed',
		'updated',
		'modpack_linked',
		'modpack_updated',
		'modpack_unlinked',
		'game_version_updated',
		'loader_updated',
		'config_files_updated',
	]),
	projectId: Schema.NullOr(Schema.String),
	projectName: Schema.NullOr(Schema.String),
	/** A file without a Modrinth project, by its name in its type's folder. */
	fileName: Schema.NullOr(Schema.String),
	currentVersionName: Schema.NullOr(Schema.String),
	newVersionName: Schema.NullOr(Schema.String),
	configFileCount: Schema.optionalKey(Num.u64),
	configFileNames: Schema.optionalKey(Schema.Array(Schema.String)),
	/** A removal of something the owner had turned off, which members never ran. */
	disabled: Schema.optionalKey(Schema.Boolean),
})
export type SharedInstanceUpdateDiff = typeof SharedInstanceUpdateDiff.Type

/** A modpack file members do not get: by its Modrinth version, or by folder and file name. */
export const RemovedFile = Schema.Union([
	Schema.Struct({ type: Schema.Literal('version'), version_id: Schema.String }),
	Schema.Struct({ type: Schema.Literal('path'), parent: Schema.String, filename: Schema.String }),
])

export const SharedInstanceInstallPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	version: Num.i32,
	name: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	gameVersion: Schema.String,
	loader: ModLoader,
	modCount: Num.u64,
	externalFileCount: Num.u64,
	modpackVersionId: Schema.NullOr(Schema.String),
	contentVersionIds: Schema.Array(Schema.String),
	externalFiles: Schema.Array(Schema.Struct({ fileName: Schema.String, fileType: Schema.String })),
	removedFiles: Schema.Array(RemovedFile),
})
export type SharedInstanceInstallPreview = typeof SharedInstanceInstallPreview.Type

export const SharedInstanceUpdatePreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	currentVersion: Schema.NullOr(Num.i32),
	latestVersion: Num.i32,
	updateAvailable: Schema.Boolean,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
})
export type SharedInstanceUpdatePreview = typeof SharedInstanceUpdatePreview.Type

export const SharedInstancePublishPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	latestVersion: Num.i32,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
	files: Schema.Array(
		Schema.Struct({
			path: Schema.String,
			size: Num.u64,
			/** In the instance, but a share cannot carry it. */
			blocked: Schema.Boolean,
			/** The share's latest version carries it. */
			shared: Schema.Boolean,
		}),
	),
})
export type SharedInstancePublishPreview = typeof SharedInstancePublishPreview.Type

export const SharedInstanceInviteLink = Schema.Struct({
	inviteId: Schema.String,
	expiresAt: Schema.DateTimeUtc,
	maxUses: Num.i32,
})
export type SharedInstanceInviteLink = typeof SharedInstanceInviteLink.Type

export const SharedInstanceInvite = Schema.Struct({
	id: Schema.String,
	expiration: Schema.DateTimeUtc,
	maxUses: Num.i32,
	uses: Num.i32,
})
export type SharedInstanceInvite = typeof SharedInstanceInvite.Type

export const SharedInstanceInviteInstallPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	inviter: Schema.NullOr(
		Schema.Struct({ id: Schema.String, name: Schema.String, avatar: Schema.NullOr(Schema.String) }),
	),
	managerId: Schema.NullOr(Schema.String),
	serverManagerName: Schema.NullOr(Schema.String),
	serverManagerIconUrl: Schema.NullOr(Schema.String),
	instanceIconUrl: Schema.NullOr(Schema.String),
	instanceIconConfig: Schema.NullOr(IconConfig),
	preview: SharedInstanceInstallPreview,
})
export type SharedInstanceInviteInstallPreview = typeof SharedInstanceInviteInstallPreview.Type

/** How many versions each share's history keeps, null for all, and how many each has now. */
export const SharedHistorySettings = Schema.Struct({
	kept: Schema.NullOr(Num.u64),
	entries: Schema.Record(Schema.String, Num.u64),
})
export type SharedHistorySettings = typeof SharedHistorySettings.Type

/** One version of a share's history: what it runs on, holds, and changed. */
export const SharedInstanceHistoryEntry = Schema.Struct({
	version: Num.i32,
	/** When the push finished, in milliseconds since the Unix epoch. */
	created: Num.i64,
	gameVersion: Schema.String,
	loader: Schema.String,
	loaderVersion: Schema.String,
	/** Projects and files, not counting config files. */
	contentCount: Num.u64,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
	/** Paths of the config files it changed, or of all it holds without a base. */
	configFiles: Schema.Array(Schema.String),
})
export type SharedInstanceHistoryEntry = typeof SharedInstanceHistoryEntry.Type

/** Why a share cannot be relinked to an instance. */
export const SharedInstanceRelinkBlocker = Schema.Union([
	/** Only the owner's instance can be relinked. */
	Schema.Struct({ type: Schema.Literal('not_owner') }),
	/** A server's shares are its own. */
	Schema.Struct({ type: Schema.Literal('server_managed') }),
	/** Another instance is linked to the share already. */
	Schema.Struct({
		type: Schema.Literal('already_linked'),
		instanceId: Schema.String,
		instanceName: Schema.String,
	}),
])

export const SharedInstanceRelinkPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	name: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	version: Num.i32,
	gameVersion: Schema.String,
	loader: ModLoader,
	gameVersionMismatch: Schema.Boolean,
	loaderMismatch: Schema.Boolean,
	blocker: Schema.NullOr(SharedInstanceRelinkBlocker),
})
export type SharedInstanceRelinkPreview = typeof SharedInstanceRelinkPreview.Type

const Instance = { instanceId: Schema.String }

export const SharingRpcs = RpcGroup.make(
	Rpc.make('GetSharedInstanceUsers', {
		payload: Instance,
		success: SharedInstanceUsers,
		error: EngineError,
	}),
	Rpc.make('InviteSharedInstanceUsers', {
		payload: { ...Instance, userIds: Schema.Array(Schema.String) },
		success: SharedInstanceUsers,
		error: EngineError,
	}),
	Rpc.make('RemoveSharedInstanceUsers', {
		payload: {
			...Instance,
			userIds: Schema.Array(Schema.String),
			hasPendingRecipients: Schema.Boolean,
		},
		success: SharedInstanceUsers,
		error: EngineError,
	}),
	Rpc.make('ListSharedInstanceInvites', {
		payload: Instance,
		success: Schema.Array(SharedInstanceInvite),
		error: EngineError,
	}),
	Rpc.make('CreateSharedInstanceInviteLink', {
		payload: {
			...Instance,
			maxAgeSeconds: Schema.NullOr(Num.i32),
			maxUses: Schema.NullOr(Num.i32),
			/** The link this one replaces, deleted once it exists. */
			replaceInviteId: Schema.NullOr(Schema.String),
		},
		success: SharedInstanceInviteLink,
		error: EngineError,
	}),
	Rpc.make('RevokeSharedInstanceInvite', {
		payload: { ...Instance, inviteId: Schema.String },
		error: EngineError,
	}),
	/** `null` when the instance has no share. */
	Rpc.make('GetSharedInstancePublishPreview', {
		payload: Instance,
		success: Schema.NullOr(SharedInstancePublishPreview),
		error: EngineError,
	}),
	/** A plain-text report of the instance's last publish, for a support request. */
	Rpc.make('GetSharedInstancePublishSupportDetails', {
		payload: Instance,
		success: Schema.NullOr(Schema.String),
		error: EngineError,
	}),
	/** The instance's share, made with its first version when it has none. */
	Rpc.make('EnsureSharedInstance', {
		payload: Instance,
		success: SharedInstanceAttachment,
		error: EngineError,
	}),
	/** Deletes the share for everyone. */
	Rpc.make('UnpublishSharedInstance', { payload: Instance, error: EngineError }),
	/** Detaches the instance from its share and keeps its files. */
	Rpc.make('UnlinkSharedInstance', { payload: Instance, error: EngineError }),
	/** Resolves a pasted invite link or id to the share relinking would attach the instance to. */
	Rpc.make('GetSharedInstanceRelinkPreview', {
		payload: { ...Instance, input: Schema.String },
		success: SharedInstanceRelinkPreview,
		error: EngineError,
	}),
	/** Attaches the instance to a share the caller owns, keeping its files. */
	Rpc.make('RelinkSharedInstance', {
		payload: { ...Instance, sharedInstanceId: Schema.String },
		error: EngineError,
	}),
	Rpc.make('DismissSharedInstanceRestoredNotice', { payload: Instance, error: EngineError }),
	/** Deletes a share the caller owns but has no instance of. */
	Rpc.make('UnpublishRemoteSharedInstance', {
		payload: { sharedInstanceId: Schema.String },
		error: EngineError,
	}),
	Rpc.make('LeaveRemoteSharedInstance', {
		payload: { sharedInstanceId: Schema.String },
		error: EngineError,
	}),
)
