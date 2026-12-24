/** The desktop host's own RPCs, beside the engine's: what only the App's Rust answers. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { AccountRpcs } from './accounts'
import { Account, Notification } from './backend'
import { DesktopCoreRpcs } from './desktop-cores'
import { hostPath, Num } from './engine/shared'
import { BackendRefused, NotSignedIn, SharingUnavailable } from './engine/sharing'
import { HostRpcs } from './host'
import { PlayingRpcs } from './playing'
import { AppSettingsRpcs } from './settings'
import { SkinRpcs } from './skins'

/** Why the engine could not start. The UI words each one; only an unknown cause carries a message. */
export const StartupFailure = Schema.TaggedUnion({
	/** The data folder was being moved, and its new disk has no room for it. */
	DirectoryMoveNoSpace: {},
	/** The data folder was being moved somewhere the App may not write. */
	DirectoryMovePermissionDenied: {},
	DirectoryMoveFailed: {},
	Unknown: { detail: Schema.String },
})
export type StartupFailure = typeof StartupFailure.Type

/** How the App's start is going. The engine starts once the window is up. */
export const Startup = Schema.TaggedUnion({
	Starting: {},
	Ready: {},
	Failed: { reason: StartupFailure },
})
export type Startup = typeof Startup.Type

/** A screenshot in an instance's `screenshots` folder. */
export const Screenshot = Schema.Struct({
	id: Schema.String,
	/** The instance whose folder holds it. Instances that sync screenshots share one folder. */
	instanceId: Schema.String,
	instanceName: Schema.String,
	fileName: Schema.String,
	createdAt: Schema.DateTimeUtc,
	/** Milliseconds since the epoch. */
	modifiedAt: Num.i64,
	groupId: Schema.NullOr(Schema.String),
	path: hostPath(),
})
export type Screenshot = typeof Screenshot.Type

/** An account on Amberite, as a friends list shows it. */
export const Person = Schema.Struct({
	userId: Schema.String,
	username: Schema.String,
	/** The name it chose to go by, shown first. */
	displayName: Schema.NullOr(Schema.String),
	avatarUrl: Schema.NullOr(Schema.String),
})
export type Person = typeof Person.Type

/** A friend who is online, and the instance they play, if any. */
export const FriendPresence = Schema.Struct({ playing: Schema.NullOr(Schema.String) })

/** A friend of the signed-in account, or a friend request either way. */
export const Friend = Schema.Struct({
	...Person.fields,
	/** False while the request waits for an answer. */
	accepted: Schema.Boolean,
	/** They sent the request. */
	incoming: Schema.Boolean,
	/** When the request was sent, ISO 8601. */
	created: Schema.String,
	/** Null while they are offline. */
	presence: Schema.NullOr(FriendPresence),
})
export type Friend = typeof Friend.Type

/** Whether the friends socket is open: presence and changes arrive only while it is. */
export const FriendsConnection = Schema.Literals(['connecting', 'online', 'offline'])
export type FriendsConnection = typeof FriendsConnection.Type

/**
 * The signed-in account's friends and the accounts it blocked, as last read. Empty while signed
 * out.
 */
export const Friends = Schema.Struct({
	/** The signed-in account, `null` while signed out. */
	userId: Schema.NullOr(Schema.String),
	friends: Schema.Array(Friend),
	blocked: Schema.Array(Person),
	connection: FriendsConnection,
})
export type Friends = typeof Friends.Type

/** The signed-in account as the backend keeps it, besides its friends and notifications. */
export const AccountState = Schema.TaggedUnion({
	SignedOut: {},
	/** Signed in, and the backend has not answered since. It is asked again after growing delays. */
	Unreachable: { userId: Schema.String },
	/** As last known: it stays while the backend cannot be reached. */
	Known: {
		user: Account.fields.user,
		minecraftAccounts: Account.fields.minecraftAccounts,
		preferences: Account.fields.preferences,
		cores: Account.fields.cores,
		shares: Account.fields.shares,
	},
})
export type AccountState = typeof AccountState.Type

/** What a call to the backend about friends fails with. */
const social = Schema.Union([NotSignedIn, SharingUnavailable, BackendRefused])
const User = { userId: Schema.String }

/** What the App's Rust keeps live of the account over the backend's friends socket. */
const SocialRpcs = RpcGroup.make(
	/** The account once the backend answered or did not, then again after each change. */
	Rpc.make('WatchAccount', { success: AccountState, stream: true }),
	/**
	 * After a call that changed the account, or to try an unreachable backend now. Connected, the
	 * backend sends each change itself, so this asks nothing.
	 */
	Rpc.make('RefreshAccount', { error: social }),
	/** The friends now, then again after each change. */
	Rpc.make('WatchFriends', { success: Friends, stream: true }),
	/** Sends a request to the account with this id or username, or accepts theirs. */
	Rpc.make('AddFriend', { payload: { user: Schema.String }, error: social }),
	/** Removes a friend, or declines or cancels a request. */
	Rpc.make('RemoveFriend', { payload: User, error: social }),
	/** Also ends a friendship or a request with them. */
	Rpc.make('BlockUser', { payload: User, error: social }),
	Rpc.make('UnblockUser', { payload: User, error: social }),
	/** The account's unread notifications now, then again after each change. */
	Rpc.make('WatchNotifications', { success: Schema.Array(Notification), stream: true }),
	Rpc.make('ReadNotification', { payload: { id: Schema.String }, error: social }),
	/** Turns down the owner's invite to a share, which also reads its notification. */
	Rpc.make('DeclineShareInvite', { payload: { sharedInstanceId: Schema.String }, error: social }),
)

/** A group screenshots are sorted into. A screenshot is in one group at most. */
export const ScreenshotGroup = Schema.Struct({ id: Schema.String, name: Schema.String })
export type ScreenshotGroup = typeof ScreenshotGroup.Type

/** A screenshot by its instance and file. */
export const ScreenshotKey = Schema.Struct({ instanceId: Schema.String, fileName: Schema.String })
export type ScreenshotKey = typeof ScreenshotKey.Type

/**
 * A screenshot call that did not finish, such as a group name that is empty or a file that could
 * not be copied. The screenshots before the failing one were changed. `reason` is for the user.
 */
export class ScreenshotActionFailed extends Schema.TaggedError<ScreenshotActionFailed>()(
	'ScreenshotActionFailed',
	{ reason: Schema.String },
) {
	override get message(): string {
		return this.reason
	}
}

export const ScreenshotRpcs = RpcGroup.make(
	/** Every instance's screenshots, the whole list now, then again after each change. */
	Rpc.make('WatchScreenshots', {
		success: Schema.Array(Screenshot),
		stream: true,
	}),
	/** The screenshot groups, now and after each change. */
	Rpc.make('WatchScreenshotGroups', { success: Schema.Array(ScreenshotGroup), stream: true }),
	/** Deletes the screenshots' files. */
	Rpc.make('DeleteScreenshots', {
		payload: { keys: Schema.Array(ScreenshotKey) },
		error: ScreenshotActionFailed,
	}),
	/** Writes the screenshots into one ZIP file at `exportPath`, a folder in it per instance. */
	Rpc.make('ExportScreenshots', {
		payload: { keys: Schema.Array(ScreenshotKey), exportPath: hostPath() },
		error: ScreenshotActionFailed,
	}),
	/**
	 * Saves an edited screenshot, a PNG no larger than the original, over it or as a copy beside
	 * it in the same group. Gives the saved screenshot's id.
	 */
	Rpc.make('SaveEditedScreenshot', {
		payload: { key: ScreenshotKey, image: Schema.Uint8Array, replace: Schema.Boolean },
		success: Schema.String,
		error: ScreenshotActionFailed,
	}),
	/** Moves the screenshots into another instance's folder. */
	Rpc.make('MoveScreenshots', {
		payload: { keys: Schema.Array(ScreenshotKey), targetInstanceId: Schema.String },
		error: ScreenshotActionFailed,
	}),
	/** A new group holding the screenshots given. */
	Rpc.make('CreateScreenshotGroup', {
		payload: { name: Schema.String, screenshotIds: Schema.Array(Schema.String) },
		success: ScreenshotGroup,
		error: ScreenshotActionFailed,
	}),
	Rpc.make('RenameScreenshotGroup', {
		payload: { id: Schema.String, name: Schema.String },
		error: ScreenshotActionFailed,
	}),
	/** Its screenshots stay, in no group. */
	Rpc.make('DeleteScreenshotGroup', {
		payload: { id: Schema.String },
		error: ScreenshotActionFailed,
	}),
	/** Puts the screenshots in the group, or in none when `groupId` is null. */
	Rpc.make('SetScreenshotGroup', {
		payload: { screenshotIds: Schema.Array(Schema.String), groupId: Schema.NullOr(Schema.String) },
		error: ScreenshotActionFailed,
	}),
)

export const DesktopRpcs = RpcGroup.make(
	/** The startup now, then each change. */
	Rpc.make('WatchStartup', { success: Startup, stream: true }),
	/** Starts the engine again after it failed. Does nothing while starting or once ready. */
	Rpc.make('RetryStartup', {}),
).merge(
	AppSettingsRpcs,
	SocialRpcs,
	AccountRpcs,
	HostRpcs,
	SkinRpcs,
	PlayingRpcs,
	ScreenshotRpcs,
	DesktopCoreRpcs,
)
