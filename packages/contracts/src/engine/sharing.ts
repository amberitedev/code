/** Sharing an instance through Amberite's backend: its share's members, invites and versions. */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { BackendError, InstanceUser, RemovedFile } from '../backend'
import { IconConfig } from '@modrinth/content-management'
import { SharedInstanceAttachment } from './instances'
import {
	Forbidden,
	InstanceNotFound,
	ModLoader,
	Num,
	Remote,
	SessionEnded,
	SharedInstanceUnavailable,
} from './shared'

/** Empty when the instance has no share. */
export const SharedInstanceUsers = Schema.Struct({
	user_ids: Schema.Array(Schema.String),
	users: Schema.Array(InstanceUser),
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

/** The backend refused the call, as its own typed error says: a share it does not know, a limit, an owner's call. */
export class BackendRefused extends Schema.TaggedError<BackendRefused>()('BackendRefused', {
	error: BackendError,
}) {
	override get message(): string {
		return this.error.message
	}
}

/** The host is not signed in to Amberite. */
export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()('NotSignedIn', {}) {
	override get message(): string {
		return 'Sign in to Amberite to share instances.'
	}
}

/** The backend could not be reached, or is not set up on this host. */
export class SharingUnavailable extends Schema.TaggedError<SharingUnavailable>()(
	'SharingUnavailable',
	{ cause: Schema.Defect() },
) {
	override get message(): string {
		return 'Amberite could not be reached. Check the connection and try again.'
	}
}

/** The instance is a member of its share, not its owner, so it cannot change the share. */
export class NotShareOwner extends Schema.TaggedError<NotShareOwner>()('NotShareOwner', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'Only the owner of a shared instance can do this.'
	}
}

/** The instance is not a member of a share, so there is nothing to unlink from. */
export class NotShareMember extends Schema.TaggedError<NotShareMember>()('NotShareMember', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'Only a member of a shared instance can unlink from it.'
	}
}

export const InviteSettingsProblem = Schema.Literals(['expiry', 'uses'])
export type InviteSettingsProblem = typeof InviteSettingsProblem.Type

/** An invite lasts up to seven days and takes at least one use. */
export class InvalidInviteSettings extends Schema.TaggedError<InvalidInviteSettings>()(
	'InvalidInviteSettings',
	{ problem: InviteSettingsProblem },
) {
	override get message(): string {
		return this.problem === 'expiry'
			? 'An invite must expire between now and seven days from now.'
			: 'An invite needs at least one use.'
	}
}

/** The text is not a shared instance ID or an invite link. */
export class InvalidShareLink extends Schema.TaggedError<InvalidShareLink>()('InvalidShareLink', {
	input: Schema.String,
}) {
	override get message(): string {
		return 'Enter a shared instance ID or an invite link.'
	}
}

/** No share or invite has this ID, or the invite expired. */
export class ShareNotFound extends Schema.TaggedError<ShareNotFound>()('ShareNotFound', {
	input: Schema.String,
}) {
	override get message(): string {
		return 'No shared instance or invite has this ID, or the invite expired.'
	}
}

export const NotShareableReason = Schema.Literals([
	'importedModpack',
	'serverProject',
	'quarantined',
	'notInstalled',
	'alreadyShared',
	'blocked',
])
export type NotShareableReason = typeof NotShareableReason.Type

/** The instance cannot be shared or linked to a share as it is. */
export class NotShareable extends Schema.TaggedError<NotShareable>()('NotShareable', {
	reason: NotShareableReason,
}) {
	override get message(): string {
		switch (this.reason) {
			case 'importedModpack':
				return 'Unlink this modpack to share your instance.'
			case 'serverProject':
				return "A server project's instance cannot be linked to a shared instance."
			case 'quarantined':
				return 'A locked instance cannot be linked to a shared instance.'
			case 'notInstalled':
				return 'The instance must finish installing before it can be linked.'
			case 'alreadyShared':
				return 'This instance is linked to a shared instance already.'
			case 'blocked':
				return 'This shared instance cannot be linked to this instance.'
		}
	}
}

export const PublishFailureKind = Schema.Literals([
	'ownerBehind',
	'limitReached',
	'fileNotAllowed',
	'tooLarge',
	'noStorage',
	'pushInFlight',
	'unchanged',
	'pushUnconfirmed',
	'diskFull',
	'egressSpent',
	'filesBroken',
	'filesUnavailable',
])
export type PublishFailureKind = typeof PublishFailureKind.Type

/** Making the share's version failed, as `kind` says. `message` has the details. */
export class PublishFailed extends Schema.TaggedError<PublishFailed>()('PublishFailed', {
	kind: PublishFailureKind,
	message: Schema.String,
}) {}

const access = [SessionEnded, Forbidden, InstanceNotFound] as const
const host = [SessionEnded, Forbidden] as const
/** What a call that asks the backend about a share fails with. */
const remote = [NotSignedIn, SharingUnavailable, SharedInstanceUnavailable, BackendRefused] as const
/** What a call that makes a version of the share before it goes on fails with. */
const publishing = [...remote, PublishFailed] as const

const Instance = { instanceId: Schema.String }

export const SharingRpcs = RpcGroup.make(
	/** The share's members and invited friends, again each time the share changes. */
	Rpc.make('WatchSharedInstanceUsers', {
		payload: Instance,
		success: SharedInstanceUsers,
		error: Schema.Union([...access, ...remote]),
		stream: true,
	}),
	Rpc.make('InviteSharedInstanceUsers', {
		payload: { ...Instance, userIds: Schema.Array(Schema.String) },
		success: SharedInstanceUsers,
		error: Schema.Union([...access, ...publishing, NotShareOwner]),
	}),
	Rpc.make('RemoveSharedInstanceUsers', {
		payload: {
			...Instance,
			userIds: Schema.Array(Schema.String),
			hasPendingRecipients: Schema.Boolean,
		},
		success: SharedInstanceUsers,
		error: Schema.Union([...access, ...remote, NotShareOwner]),
	}),
	/** The owner's invite links that still work, again each time the share changes. */
	Rpc.make('WatchSharedInstanceInvites', {
		payload: Instance,
		success: Schema.Array(SharedInstanceInvite),
		error: Schema.Union([...access, ...remote, NotShareOwner]),
		stream: true,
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
		error: Schema.Union([...access, ...publishing, NotShareOwner, InvalidInviteSettings]),
	}),
	Rpc.make('RevokeSharedInstanceInvite', {
		payload: { ...Instance, inviteId: Schema.String },
		error: Schema.Union([...access, ...remote, NotShareOwner]),
	}),
	/** `null` when the instance has no share. */
	Rpc.make('GetSharedInstancePublishPreview', {
		payload: Instance,
		success: Schema.NullOr(SharedInstancePublishPreview),
		error: Schema.Union([...access, ...remote]),
	}).annotate(Remote, true),
	/** A plain-text report of the instance's last publish, for a support request. */
	Rpc.make('GetSharedInstancePublishSupportDetails', {
		payload: Instance,
		success: Schema.NullOr(Schema.String),
		error: Schema.Union([...access]),
	}),
	/** The instance's share, made with its first version when it has none. */
	Rpc.make('EnsureSharedInstance', {
		payload: Instance,
		success: SharedInstanceAttachment,
		error: Schema.Union([...access, ...publishing, NotShareable]),
	}),
	/**
	 * A new version of the share from the instance: `filePaths` go with it, and files the latest
	 * version shares stay shared unless in `removedPaths` or gone. `serverCoreId` is a Core of the
	 * owner's running a linked server, which keeps the share's home copy. It runs to its end even
	 * when the caller goes, with a loading bar.
	 */
	Rpc.make('PublishSharedInstance', {
		payload: {
			...Instance,
			filePaths: Schema.Array(Schema.String),
			removedPaths: Schema.Array(Schema.String),
			serverCoreId: Schema.NullOr(Schema.String),
		},
		success: SharedInstanceAttachment,
		error: Schema.Union([...access, ...publishing, NotShareOwner]),
	}),
	/** Deletes the share for everyone. */
	Rpc.make('UnpublishSharedInstance', {
		payload: Instance,
		error: Schema.Union([...access, ...remote, NotShareOwner]),
	}).annotate(Remote, true),
	/** Detaches the instance from its share and keeps its files. */
	Rpc.make('UnlinkSharedInstance', {
		payload: Instance,
		error: Schema.Union([...access, NotShareMember]),
	}).annotate(Remote, true),
	/** Resolves a pasted invite link or id to the share relinking would attach the instance to. */
	Rpc.make('GetSharedInstanceRelinkPreview', {
		payload: { ...Instance, input: Schema.String },
		success: SharedInstanceRelinkPreview,
		error: Schema.Union([...access, ...remote, InvalidShareLink, ShareNotFound, NotShareable]),
	}),
	/** Attaches the instance to a share the caller owns, keeping its files. */
	Rpc.make('RelinkSharedInstance', {
		payload: { ...Instance, sharedInstanceId: Schema.String },
		error: Schema.Union([...access, ...remote, NotShareable]),
	}),
	Rpc.make('DismissSharedInstanceRestoredNotice', {
		payload: Instance,
		error: Schema.Union([...access]),
	}),
	/** Deletes a share the caller owns but has no instance of. */
	Rpc.make('UnpublishRemoteSharedInstance', {
		payload: { sharedInstanceId: Schema.String },
		error: Schema.Union([...host, ...remote]),
	}),
	Rpc.make('LeaveRemoteSharedInstance', {
		payload: { sharedInstanceId: Schema.String },
		error: Schema.Union([...host, ...remote]),
	}),
)
