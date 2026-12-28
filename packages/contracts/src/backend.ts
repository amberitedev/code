/**
 * The backend's contract. Every call is an Effect RPC at `POST /rpc`, JSON, one per request; only
 * sockets and images stay plain HTTP (`Paths`). A version's files travel as an attachment: raw bytes
 * after the JSON and a newline, as `application/octet-stream`, which the backend never parses.
 */
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Struct from 'effect/Struct'
import { Rpc, RpcGroup, RpcMiddleware } from 'effect/rpc'

import { IconConfig } from '@modrinth/content-management'

import { MAX_PROOFS, MAX_VERSION_FILES } from './limits'
import { HeldVersion, Sha256 } from './store'
import { StoreHost } from './tickets'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A value the backend refuses, such as a malformed name or an expired link. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()('InvalidInput', {
	message: Schema.String,
}) {}

export const NotFoundResource = Schema.Literals([
	'user',
	'userLock',
	'minecraftAccount',
	'core',
	'serverCore',
	'share',
	'shareVersion',
	'shareWithoutVersion',
	'icon',
	'invite',
	'inviteGone',
	'pendingInvite',
	'item',
	'hidden',
])
const NotFoundText: Record<typeof NotFoundResource.Type, string> = {
	user: 'User not found',
	userLock: 'User is not locked',
	minecraftAccount: 'That Minecraft account is not linked to yours',
	core: 'Core not found',
	serverCore: 'Core was not found',
	share: 'Shared instance was not found',
	shareVersion: 'Shared version was not found',
	shareWithoutVersion: 'Shared instance has no version',
	icon: 'Icon was not found',
	invite: 'Invite was not found',
	inviteGone: 'Invite is invalid or expired',
	pendingInvite: 'Pending invite was not found',
	item: 'The requested item(s) were not found or no authorization to access the requested item(s)',
	hidden: 'Not found',
}
export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {
	resource: NotFoundResource,
	message: Schema.String,
}) {
	/** The error for `resource`, with the text it always has. */
	static of(resource: typeof NotFoundResource.Type) {
		return new NotFound({ resource, message: NotFoundText[resource] })
	}
}

/** The caller may not do this, such as a member editing a share only its owner may. */
export const ForbiddenReason = Schema.Literals([
	'notAdmin',
	'staffAccount',
	'notModerator',
	'scenarioLogin',
	'accountLocked',
	'notOwner',
	'quarantined',
	'sharingBlocked',
	'accessRevoked',
	'ownerCannotLeave',
	'coreOwnerLocked',
	'coreScope',
	'coreOwnedElsewhere',
	'serverFollowsOwnShare',
	'serverOwnerOnly',
	'editOtherUser',
	'friendSelf',
	'friendBlocked',
	'friendRequestsOff',
	'friendRequestsMutualOnly',
])
const ForbiddenText: Record<typeof ForbiddenReason.Type, string> = {
	notAdmin: 'You must be an admin to manage user access',
	staffAccount: 'Cannot lock a staff account',
	notModerator: 'Moderator access is required',
	scenarioLogin: 'Scenario login cannot access a real account',
	accountLocked: 'Your account is locked and cannot perform this action',
	notOwner: 'Only the owner can change this shared instance',
	quarantined: 'Shared instance is quarantined',
	sharingBlocked: 'This account cannot use sharing',
	accessRevoked: 'Shared instance access was revoked',
	ownerCannotLeave: 'The owner cannot leave their own instance',
	coreOwnerLocked: 'The account of this Core is locked',
	coreScope: 'A Core reaches only the shares of its own servers',
	coreOwnedElsewhere: 'That Core belongs to another account',
	serverFollowsOwnShare: 'A server can only follow your own share or one you joined',
	serverOwnerOnly: "Only the server's owner can share it",
	editOtherUser: 'You do not have permission to edit this user!',
	friendSelf: 'You cannot add yourself as a friend!',
	friendBlocked: "You've blocked the other user or have been blocked by them!",
	friendRequestsOff: 'Friend requests are disabled for this user!',
	friendRequestsMutualOnly: 'This user only accepts requests from mutual friends!',
}
export class Forbidden extends Schema.TaggedError<Forbidden>()('Forbidden', {
	reason: ForbiddenReason,
	message: Schema.String,
}) {
	/** The error for `reason`, with the text it always has. */
	static of(reason: typeof ForbiddenReason.Type) {
		return new Forbidden({ reason, message: ForbiddenText[reason] })
	}
}

/** The request clashes with what is there, such as a friend request to a friend. */
export const ConflictReason = Schema.Literals([
	'mainMinecraftAccount',
	'alreadyFriends',
	'friendAcceptOwn',
	'friendRequestExists',
	'blockSelf',
	'versionCurrent',
	'versionUploading',
	'newerVersion',
])
const ConflictText: Record<typeof ConflictReason.Type, string> = {
	mainMinecraftAccount: 'Your main Minecraft account cannot be unlinked. Pick another one first.',
	alreadyFriends: 'You are already friends with this user!',
	friendAcceptOwn: 'You cannot accept your own friend request!',
	friendRequestExists: 'A friend request already exists. Please try again.',
	blockSelf: 'You cannot block yourself',
	versionCurrent: 'The current version cannot be deleted.',
	versionUploading: 'This version is still uploading.',
	newerVersion: 'This instance has a newer version. Get it first, then push again.',
}
export class Conflict extends Schema.TaggedError<Conflict>()('Conflict', {
	reason: ConflictReason,
	message: Schema.String,
}) {
	/** The error for `reason`, with the text it always has. */
	static of(reason: typeof ConflictReason.Type) {
		return new Conflict({ reason, message: ConflictText[reason] })
	}
}

/** Too many tries. `minutes` is how long to wait, for the reasons that say so. */
export class RateLimited extends Schema.TaggedError<RateLimited>()('RateLimited', {
	reason: Schema.Literals(['wrongCodes', 'codeRequests']),
	minutes: Schema.optional(Count),
	message: Schema.String,
}) {
	static wrongCodes(minutes: number) {
		return new RateLimited({
			reason: 'wrongCodes',
			minutes,
			message: `Too many wrong codes. Try again in ${minutes} minutes.`,
		})
	}
	static codeRequests() {
		return new RateLimited({
			reason: 'codeRequests',
			message: 'Too many sign-in codes were asked for. Try again later.',
		})
	}
}

/** Something the backend relies on is down or not set up, such as a Core. */
export const UnavailableReason = Schema.Literals(['coreOffline', 'noTicketKey'])
const UnavailableText: Record<typeof UnavailableReason.Type, string> = {
	coreOffline: 'This Core is not connected to Amberite right now.',
	noTicketKey: 'This backend has no ticket key configured',
}
export class Unavailable extends Schema.TaggedError<Unavailable>()('Unavailable', {
	reason: UnavailableReason,
	message: Schema.String,
}) {
	/** The error for `reason`, with the text it always has. */
	static of(reason: typeof UnavailableReason.Type) {
		return new Unavailable({ reason, message: UnavailableText[reason] })
	}
}

/** Over a limit, such as a share's size or the account's storage. `limit` is in the unit of `reason`. */
export class LimitReached extends Schema.TaggedError<LimitReached>()('LimitReached', {
	reason: Schema.Literals(['shareGigabytes', 'storageGigabytes', 'minecraftAccounts']),
	limit: Count,
	message: Schema.String,
}) {
	static shareGigabytes(limit: number) {
		return new LimitReached({
			reason: 'shareGigabytes',
			limit,
			message: `A shared instance can hold at most ${limit} GB of files`,
		})
	}
	static storageGigabytes(limit: number) {
		return new LimitReached({
			reason: 'storageGigabytes',
			limit,
			message: `This push needs more than your ${limit} GB of shared storage. Delete old versions to free space.`,
		})
	}
	static minecraftAccounts(limit: number) {
		return new LimitReached({
			reason: 'minecraftAccounts',
			limit,
			message: `At most ${limit} Minecraft accounts can be linked`,
		})
	}
}

/** A session, Core key or sign-in that is missing, wrong or expired. */
export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()(
	'InvalidCredentials',
	{ message: Schema.String },
) {}

export class AccountLocked extends Schema.TaggedError<AccountLocked>()('AccountLocked', {
	message: Schema.String,
}) {}

/** The Core's key belongs to a Core since removed from its account. The Core un-pairs. */
export class CoreRemoved extends Schema.TaggedError<CoreRemoved>()('CoreRemoved', {
	message: Schema.String,
}) {}

/** Mojang did not sign this `MinecraftProof`, or it is too old. */
export class ProofRefused extends Schema.TaggedError<ProofRefused>()('ProofRefused', {
	message: Schema.String,
}) {}

/** A sign-in code that matches nothing. */
export class WrongCode extends Schema.TaggedError<WrongCode>()('WrongCode', {
	message: Schema.String,
}) {}

/** A sign-in code past its time. The Core asks for a new one. */
export class CodeExpired extends Schema.TaggedError<CodeExpired>()('CodeExpired', {
	message: Schema.String,
}) {}

/** The Core is signed in to an account already. */
export class AlreadySignedIn extends Schema.TaggedError<AlreadySignedIn>()('AlreadySignedIn', {
	message: Schema.String,
}) {}

/** The caller was a member of the share and no longer is: its access was revoked. */
export class NotMember extends Schema.TaggedError<NotMember>()('NotMember', {
	message: Schema.String,
}) {}

/** No Core has room for a new version of the share. */
export class NoStorage extends Schema.TaggedError<NoStorage>()('NoStorage', {
	message: Schema.String,
}) {}

/** Another push of the share is still uploading. */
export class PushInFlight extends Schema.TaggedError<PushInFlight>()('PushInFlight', {
	message: Schema.String,
}) {}

/** Every error a call to the backend can fail with, for code that handles them all alike. */
export const BackendError = Schema.Union([
	InvalidInput,
	NotFound,
	Forbidden,
	Conflict,
	RateLimited,
	Unavailable,
	LimitReached,
	InvalidCredentials,
	AccountLocked,
	CoreRemoved,
	ProofRefused,
	WrongCode,
	CodeExpired,
	AlreadySignedIn,
	NotMember,
	NoStorage,
	PushInFlight,
])
export type BackendError = typeof BackendError.Type

/** Each with exactly the range Rust's integer of that size holds, which `import!` maps to it. */
const U8 = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))
const U32 = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_294_967_295 }))
const I32 = Schema.Int.check(Schema.isBetween({ minimum: -2_147_483_648, maximum: 2_147_483_647 }))
const Port = Schema.Int.check(
	Schema.isBetween({ minimum: 0, maximum: 65535 }),
	Schema.isGreaterThanOrEqualTo(1),
)

const Sha1 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))

/** Text a person typed or a name: not blank, at most `max` characters. */
const Text = (max = 256) => Schema.String.check(Schema.isMaxLength(max), Schema.isPattern(/\S/))

/** A key the caller may leave out, which reads as null. */
const Nullable = <S extends Schema.Top>(schema: S) =>
	Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

const IconImage = Schema.Uint8Array.check(Schema.isMaxLength(256 * 1024))

export const Role = Schema.Literals(['developer', 'moderator', 'admin'])
export type Role = typeof Role.Type

export const UserLock = Schema.Struct({
	lockedBy: Schema.String,
	reason: Schema.String,
	created: Schema.String,
})
export type UserLock = typeof UserLock.Type

/** A profile. `allowFriendRequests` is the account's own, null for anyone else. */
export const User = Schema.Struct({
	id: Schema.String,
	/** The name of its main Minecraft account. */
	username: Schema.String,
	/** The name it chose to go by, shown first. Never unique. */
	displayName: Nullable(Schema.String),
	avatarUrl: Nullable(Schema.String),
	bio: Nullable(Schema.String),
	created: Schema.String,
	role: Role,
	allowFriendRequests: Nullable(Schema.Boolean),
	/** For a moderator, when the account is locked. */
	lock: Schema.optionalKey(Schema.NullOr(UserLock)),
})
export type User = typeof User.Type

export const SearchUser = Schema.Struct({
	id: Schema.String,
	/** The linked Minecraft account's name that matched, which need not be the main one's. */
	username: Schema.String,
	displayName: Nullable(Schema.String),
	avatarUrl: Nullable(Schema.String),
})
export type SearchUser = typeof SearchUser.Type

/** A name to go by. The backend decodes it and refuses with the check's message. */
export const DisplayName = Schema.String.check(
	Schema.isPattern(/^[^\s\p{C}]([^\p{C}]{0,30}[^\s\p{C}])?$/u, {
		message: 'A display name has 1 to 32 characters and no space at either end',
	}),
)

/** The most Minecraft accounts one Amberite account can link. */
export const MAX_MINECRAFT_ACCOUNTS = 10

const MinecraftId = Schema.String.check(
	Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
)

/** The chat key Mojang certified for a player, from its `/player/certificates`. */
export const PlayerCertificate = Schema.Struct({
	/** SPKI DER. */
	publicKey: Schema.Uint8Array.check(Schema.isMaxLength(1024)),
	/** Epoch milliseconds. */
	expiresAt: Count,
	/** Its `publicKeySignatureV2`. */
	signature: Schema.Uint8Array.check(Schema.isMaxLength(1024)),
})

/** The `textures` property of a player's signed profile, which holds the account's current name. */
export const SignedTextures = Schema.Struct({
	value: Schema.String.check(Schema.isMaxLength(8192)),
	signature: Schema.Uint8Array.check(Schema.isMaxLength(1024)),
})

/**
 * That the caller owns a Minecraft account, checked without its token: `signature` is by the chat
 * key Mojang certified for that player, over `amberite sign-in`, the backend's origin, `id`,
 * `signedAt` and `end of amberite sign-in`, joined with `\n`.
 */
export const MinecraftProof = Schema.Struct({
	id: MinecraftId,
	/** Epoch milliseconds by Mojang's clock, not the computer's own. */
	signedAt: Count,
	/** RSA PKCS#1 v1.5 with SHA-256. */
	signature: Schema.Uint8Array.check(Schema.isMaxLength(1024)),
	certificate: PlayerCertificate,
	profile: SignedTextures,
})
export type MinecraftProof = typeof MinecraftProof.Type

/** A Minecraft account linked to an Amberite account. */
export const LinkedMinecraftAccount = Schema.Struct({
	id: Schema.String,
	/** As of the last time the App proved it. */
	name: Schema.String,
	/** Its name is the Amberite account's username. */
	main: Schema.Boolean,
})
export type LinkedMinecraftAccount = typeof LinkedMinecraftAccount.Type

const PlayerMinecraftAccounts = Schema.Array(
	Schema.Struct({ id: Schema.String, name: Schema.String }),
)

/** Everyone who may play on a Core's servers, by their Minecraft accounts. */
export const PlayerAccounts = Schema.Struct({
	/** The Core's owner, who plays on all of them. */
	owner: PlayerMinecraftAccounts,
	/** Those a server is shared with, invited or joined. */
	players: Schema.Array(
		Schema.Struct({
			serverId: Schema.String,
			userId: Schema.String,
			accounts: PlayerMinecraftAccounts,
		}),
	),
})
export type PlayerAccounts = typeof PlayerAccounts.Type

/** A session as its account lists it. */
export const UserSession = Schema.Struct({
	id: Schema.String,
	userId: Schema.String,
	created: Schema.String,
	lastLogin: Schema.String,
	expires: Schema.String,
	/** Until when `RefreshSession` can rotate it. */
	refreshExpires: Schema.String,
	userAgent: Schema.String,
	ip: Schema.String,
	/** It is the session making the request. */
	current: Schema.Boolean,
})
export type UserSession = typeof UserSession.Type

/** A new session, with its token. */
export const AuthSession = Schema.Struct({
	...UserSession.fields,
	session: Schema.String,
})
export type AuthSession = typeof AuthSession.Type

export const UserUpdate = Schema.Struct({
	/** Null goes back to the username. */
	displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
	bio: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(160)))),
	allowFriendRequests: Schema.optionalKey(Schema.Boolean),
})
export type UserUpdate = typeof UserUpdate.Type

export const Theme = Schema.Literals(['light', 'dark', 'oled', 'cocoa', 'retro'])
export type Theme = typeof Theme.Type

export const LayoutOption = Schema.Literals(['grid', 'rows'])
export type LayoutOption = typeof LayoutOption.Type

export const FriendPrivacy = Schema.Literals(['none', 'mutual', 'everyone'])
export type FriendPrivacy = typeof FriendPrivacy.Type

export const InvitePrivacy = Schema.Literals(['none', 'friends', 'everyone'])
export type InvitePrivacy = typeof InvitePrivacy.Type

/** Who sees when the account is online and what it plays. */
export const ActivityPrivacy = Schema.Literals(['none', 'friends'])
export type ActivityPrivacy = typeof ActivityPrivacy.Type

export const AppearancePreferences = Schema.Struct({
	auto: Schema.Boolean,
	theme: Theme,
})
export type AppearancePreferences = typeof AppearancePreferences.Type

export const BehaviorPreferences = Schema.Struct({
	minimizeApp: Schema.Boolean,
	refocusOnGameClose: Schema.Boolean,
	hideRightSidebar: Schema.Boolean,
	showJumpIn: Schema.Boolean,
	compactInstanceCards: Schema.Boolean,
	showPlayTime: Schema.Boolean,
	hideNametag: Schema.Boolean,
	showAllScreenshots: Schema.Boolean,
	showFilesTabInInstances: Schema.Boolean,
	showWorldsTabInInstances: Schema.Boolean,
	showScreenshotsTabInInstances: Schema.Boolean,
	showSkinSelectorInSidebar: Schema.Boolean,
	quickInstanceCount: U8,
	warnOnUnknownModpacks: Schema.Boolean,
	skipNonEssentialWarnings: Schema.Boolean,
})
export type BehaviorPreferences = typeof BehaviorPreferences.Type

export const LocalizationPreferences = Schema.Struct({
	locale: Schema.String.check(Schema.isMaxLength(35), Schema.isPattern(/^[a-zA-Z0-9-]+$/)),
})
export type LocalizationPreferences = typeof LocalizationPreferences.Type

export const LayoutPreferences = Schema.Struct({
	mods: LayoutOption,
	plugins: LayoutOption,
	datapacks: LayoutOption,
	shaders: LayoutOption,
	resourcepacks: LayoutOption,
	modpacks: LayoutOption,
	servers: LayoutOption,
	users: LayoutOption,
})
export type LayoutPreferences = typeof LayoutPreferences.Type

export const SidebarPreferences = Schema.Struct({
	rightAlignedSearch: Schema.Boolean,
	leftAlignedContent: Schema.Boolean,
})
export type SidebarPreferences = typeof SidebarPreferences.Type

export const SocialPreferences = Schema.Struct({
	friendPrivacy: FriendPrivacy,
	sharedInstancesPrivacy: InvitePrivacy,
	activityPrivacy: ActivityPrivacy,
})
export type SocialPreferences = typeof SocialPreferences.Type

export const UserPreferences = Schema.Struct({
	appearance: AppearancePreferences,
	behavior: BehaviorPreferences,
	localization: LocalizationPreferences,
	layouts: LayoutPreferences,
	sidebars: SidebarPreferences,
	social: SocialPreferences,
})
export type UserPreferences = typeof UserPreferences.Type

const partial = <Fields extends Schema.Struct.Fields>(schema: Schema.Struct<Fields>) =>
	Schema.optionalKey(schema.mapFields(Struct.map(Schema.optionalKey)))

/** Each preference group, with only the fields that change. */
export const PreferencesUpdate = Schema.Struct({
	appearance: partial(AppearancePreferences),
	behavior: partial(BehaviorPreferences),
	localization: partial(LocalizationPreferences),
	layouts: partial(LayoutPreferences),
	sidebars: partial(SidebarPreferences),
	social: partial(SocialPreferences),
})
export type PreferencesUpdate = typeof PreferencesUpdate.Type

export const NotificationAction = Schema.Struct({
	name: Schema.String,
	/** The method and the route to call. */
	actionRoute: Schema.Tuple([Schema.String, Schema.String]),
})
export type NotificationAction = typeof NotificationAction.Type

export const Notification = Schema.Struct({
	id: Schema.String,
	userId: Schema.String,
	read: Schema.Boolean,
	created: Schema.String,
	/** What happened, by `type`, as upstream's pages read it. */
	body: Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [
		Schema.Record(Schema.String, Schema.Unknown),
	]),
	name: Schema.String,
	text: Schema.String,
	link: Schema.String,
	actions: Schema.Array(NotificationAction),
})
export type Notification = typeof Notification.Type

/** A friend's presence: what they play. */
export const UserStatus = Schema.Struct({
	userId: Schema.String,
	profileName: Nullable(Schema.String),
	lastUpdate: Schema.String,
})
export type UserStatus = typeof UserStatus.Type

/** A friendship or a request for one, with the other account's profile. */
export const Friendship = Schema.Struct({
	user: SearchUser,
	/** False while the request waits for an answer. */
	accepted: Schema.Boolean,
	/** This account sent the request. */
	sent: Schema.Boolean,
	created: Schema.String,
})
export type Friendship = typeof Friendship.Type

const IdList = Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(
	Schema.isMaxLength(100),
)

export const NewSignInCode = Schema.Struct({
	coreId: Schema.String.check(Schema.isBetweenLength(1, 64)),
	/** The machine's name, shown to the owner before they approve. */
	name: Schema.String.check(Schema.isBetweenLength(1, 64)),
	/** Where the App reaches the Core, `https://ip:port`. */
	address: Schema.String.check(Schema.isBetweenLength(1, 512)),
	/** SHA-256 of the Core's certificate, lowercase hex. */
	certFingerprint: Nullable(Sha256),
})
export type NewSignInCode = typeof NewSignInCode.Type

export const SignInCode = Schema.Struct({
	code: Schema.String,
	/** The Core's key, which becomes a Core's key once the owner approves. */
	key: Schema.String,
	/** Seconds. */
	expiresIn: Schema.Int,
	/** Seconds. */
	pollInterval: Schema.Int,
})
export type SignInCode = typeof SignInCode.Type

export const CoreOwner = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
})
export type CoreOwner = typeof CoreOwner.Type

export const SignInStatus = Schema.Union([
	Schema.TaggedStruct('Pending', {}),
	Schema.TaggedStruct('Approved', { account: CoreOwner }),
])
export type SignInStatus = typeof SignInStatus.Type

export const StateReport = Schema.Struct({
	version: Schema.String.check(Schema.isBetweenLength(1, 32)),
	/**
	 * Where this Core is on its own network, `https://ip:port`. The App connects there when it
	 * is on that network, and the store answers there.
	 */
	address: Schema.String.check(Schema.isBetweenLength(1, 512)),
	/** Where its store is reached from outside, once known. */
	publicAddress: Nullable(Schema.String.check(Schema.isBetweenLength(1, 512))),
	/** SHA-256 of the Core's certificate, lowercase hex: the only program the App connects to. */
	certFingerprint: Sha256,
})
export type StateReport = typeof StateReport.Type

export const StorageReport = Schema.Struct({
	/** This Core offers storage to other people's shares. Off, it holds only its owner's. */
	enabled: Schema.Boolean,
	/** The Core is installed as a service. */
	service: Schema.Boolean,
	cap: Count,
	used: Count,
	/** Free on the store's disk. */
	free: Count,
	/** What it may serve a day, and has served today (UTC). */
	egressCap: Count,
	egressToday: Count,
	/** The versions the store holds whole: all of them, or with `gone` those new to it. */
	versions: Schema.Array(HeldVersion).check(Schema.isMaxLength(10_000)),
	/** What it held at its last report and no longer does. Absent when `versions` is everything. */
	gone: Schema.optionalKey(Schema.Array(Sha256).check(Schema.isMaxLength(10_000))),
})
export type StorageReport = typeof StorageReport.Type

export const PullOrder = Schema.Struct({
	root: Schema.String,
	/** A pull ticket naming the source Core. */
	ticket: Schema.String,
})
export type PullOrder = typeof PullOrder.Type

export const StorageAnswer = Schema.Struct({
	/** Versions to stop holding. */
	drop: Schema.Array(Schema.String),
	/** Versions to copy from another Core. */
	pull: Schema.Array(PullOrder),
})
export type StorageAnswer = typeof StorageAnswer.Type

export const ListedCore = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The Core's own version. Null until it has started once since it learned to report it. */
	version: Nullable(Schema.String),
	/** Where this Core is on its own network, reported by the Core itself. */
	address: Schema.String,
	/** Where this Core is on the internet, once it has proven it can be reached there. */
	publicAddress: Nullable(Schema.String),
	/**
	 * SHA-256 of this Core's certificate. The App connects only to the program that holds it.
	 * Null for a Core that has not reported one yet.
	 */
	certFingerprint: Nullable(Schema.String),
	created: Schema.String,
	lastSeen: Schema.String,
})
export type ListedCore = typeof ListedCore.Type

/** `ip:port`, an IPv6 address in brackets, as many as `connect::MAX_CANDIDATES`. */
const Candidates = Schema.Array(
	Schema.String.check(Schema.isPattern(/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]):\d{1,5}$/i)),
).check(Schema.isMaxLength(8))

/** A device that wants a direct connection to a Core. */
export const Dialer = Schema.Struct({
	/** SHA-256 of the certificate it will show, lowercase hex. */
	id: Sha256,
	/** Where it might be reached, `ip:port` on UDP, best first. At most eight. */
	candidates: Candidates,
})
export type Dialer = typeof Dialer.Type

/** What it takes to connect to one of the account's Cores. */
export const ReachedCore = Schema.Struct({
	core: ListedCore,
	/** Where the Core listens for the `dialer`. Null without one, and while the Core is offline. */
	candidates: Schema.NullOr(Candidates),
	/** Traded for a session on the Core. */
	ticket: Schema.String,
})
export type ReachedCore = typeof ReachedCore.Type

/** What the backend sends a Core on its link socket. */
export const CoreMessage = Schema.Union([
	/** A device to dial back. */
	Schema.TaggedStruct('Introduction', {
		/** Names the answer. */
		request: Schema.String,
		dialer: Dialer,
	}),
	/** What changed of what it should store. */
	Schema.TaggedStruct('Store', StorageAnswer.fields),
	/** `ListPlayerAccounts` answers something else than before. */
	Schema.TaggedStruct('PlayersChanged', {}),
])
export type CoreMessage = typeof CoreMessage.Type

/** What a Core answers to an introduction: where it listens for the device. */
export const Introduced = Schema.Struct({
	request: Schema.String.check(Schema.isBetweenLength(1, 64)),
	candidates: Candidates,
})
export type Introduced = typeof Introduced.Type

export const OnlineStatus = Schema.Literals(['unknown', 'running', 'stopped'])
export type OnlineStatus = typeof OnlineStatus.Type

export const LinkedServer = Schema.Struct({
	/** The Minecraft address, `host:port`. */
	domain: Schema.String,
	region: Schema.String,
	onlineStatus: Nullable(OnlineStatus),
})
export type LinkedServer = typeof LinkedServer.Type

export const JoinType = Schema.Literals(['owner', 'invite', 'link'])
export type JoinType = typeof JoinType.Type

/** Someone a share or a server is shared with. */
export const InstanceUser = Schema.Struct({
	...SearchUser.fields,
	/** Null while the invite is pending. */
	joinedAt: Nullable(Schema.String),
	joinType: JoinType,
	lastPlayed: Nullable(Schema.String),
})
export type InstanceUser = typeof InstanceUser.Type

export const InviteLink = Schema.Struct({
	id: Schema.String,
	expiration: Schema.String,
	/** 0 for no limit. */
	maxUses: U32,
	uses: U32,
})
export type InviteLink = typeof InviteLink.Type

export const InstanceUsers = Schema.Struct({
	users: Schema.Array(InstanceUser),
	/** Invite links someone can still use. */
	tokens: U32,
	/** For whoever may change them: every link that has not expired, soonest to expire first. */
	links: Schema.NullOr(Schema.Array(InviteLink)),
})
export type InstanceUsers = typeof InstanceUsers.Type

export const ShareIcon = Schema.Union([
	/** An uploaded image, at most 256 KiB. */
	Schema.TaggedStruct('Image', { image: IconImage }),
	/** An icon editor icon: only its settings, which clients draw themselves. */
	Schema.TaggedStruct('Generated', { config: IconConfig }),
	Schema.TaggedStruct('None', {}),
])
export type ShareIcon = typeof ShareIcon.Type

export const NewInviteLink = Schema.Struct({
	/** Seconds, a week when absent. 0 is a year. */
	maxAge: Schema.optionalKey(U32.check(Schema.isLessThanOrEqualTo(31536000))),
	/** 0, the default, for no limit. */
	maxUses: Schema.optionalKey(U32.check(Schema.isLessThanOrEqualTo(10000))),
})
export type NewInviteLink = typeof NewInviteLink.Type

export const Inviter = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar: Nullable(Schema.String),
})
export type Inviter = typeof Inviter.Type

export const InviteManager = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('user'),
		id: Schema.String,
		name: Schema.String,
		avatar: Nullable(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('server'),
		name: Schema.String,
		icon: Nullable(Schema.String),
	}),
])
export type InviteManager = typeof InviteManager.Type

export const InviteUser = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar: Nullable(Schema.String),
	joinedAt: Nullable(Schema.String),
})
export type InviteUser = typeof InviteUser.Type

/**
 * A file of a modpack that members do not get: by its Modrinth version, or, for a file Modrinth
 * does not know, by its folder and file name.
 */
export const RemovedFile = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('version'),
		versionId: Text(),
	}),
	Schema.Struct({
		type: Schema.Literal('path'),
		parent: Schema.String,
		filename: Schema.String,
	}),
])
export type RemovedFile = typeof RemovedFile.Type

/**
 * A file of a version that lives on the stores. Content files (mods and the like) are named by
 * their file name, every other file by its path in the instance or server folder.
 */
export const ExternalFile = Schema.Struct({
	fileName: Text(1024),
	fileType: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,64}$/)),
	fileSize: Count,
	/** What a member's install compares to skip a file it already has. */
	sha1: Sha1,
	/** The SHA-256 of the plain bytes. */
	sha256: Sha256,
	/** The SHA-256 of the encrypted object, which names it on the stores. */
	object: Sha256,
	objectSize: Count,
	/** The file's own key. Absent for content files, whose key derives from `sha256`. */
	key: Schema.optionalKey(Sha256),
})
export type ExternalFile = typeof ExternalFile.Type

/** A version's upstream fields, which a push sends beside the files. */
export const VersionContent = Schema.Struct({
	/** The Modrinth versions of its content. */
	modrinthIds: Schema.Array(Text()).check(Schema.isMaxLength(1000)),
	/** The Modrinth version of the modpack it is based on. */
	modpackId: Nullable(Text()),
	/** Files of the modpack that members do not get. Only with a modpack. */
	removedFiles: Schema.Array(RemovedFile).check(Schema.isMaxLength(MAX_VERSION_FILES)),
	gameVersion: Text(),
	loader: Schema.Literals(['vanilla', 'fabric', 'forge', 'quilt', 'neoforge']),
	/** Empty for vanilla. */
	loaderVersion: Schema.String,
})
export type VersionContent = typeof VersionContent.Type

/** A share the caller can install, as of its latest ready version: what an Install card shows. */
export const SharedInstanceSummary = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The URL of an uploaded image. Null for an icon editor icon, which `iconConfig` holds. */
	icon: Nullable(Schema.String),
	iconConfig: Nullable(IconConfig),
	ownerId: Schema.String,
	/** The version an install follows. */
	version: I32,
	gameVersion: Schema.String,
	loader: VersionContent.fields.loader,
})
export type SharedInstanceSummary = typeof SharedInstanceSummary.Type

/**
 * A version as its owner pushed it, and as members get it: an attachment. The backend never reads
 * it, so whoever installs it checks it.
 */
export const VersionManifest = Schema.Struct({
	content: VersionContent,
	/** The hash of its sorted distinct object hashes and their sizes, which names it on the stores. */
	versionHash: Sha256,
	externalFiles: Schema.Array(ExternalFile),
})
export type VersionManifest = typeof VersionManifest.Type

/** What an invite shows of a version before anyone accepts: no keys and no hashes. */
export const VersionPreview = Schema.Struct({
	content: VersionContent,
	files: Schema.Array(Schema.Struct(Struct.pick(ExternalFile.fields, ['fileName', 'fileType']))),
})
export type VersionPreview = typeof VersionPreview.Type

/** Where a ready version's files are, and the fetch ticket for them. */
export const VersionDownload = Schema.Struct({
	holders: Schema.Array(StoreHost),
	ticket: Schema.String,
})
export type VersionDownload = typeof VersionDownload.Type

/** The Core the owner uploads a version's files to, and the store ticket for it. */
export const VersionUpload = Schema.Struct({
	core: StoreHost,
	ticket: Schema.String,
	expires: Schema.String,
})
export type VersionUpload = typeof VersionUpload.Type

export const VersionReports = Schema.Struct({
	/** Members whose files decrypted to the wrong bytes. */
	content: U32,
})
export type VersionReports = typeof VersionReports.Type

/** One version of a share. Its `VersionManifest` comes beside it. */
export const InstanceVersion = Schema.Struct({
	version: I32,
	/** Its files are on the stores, so members can install it. */
	ready: Schema.Boolean,
	/** Once it is ready and has files. */
	download: Schema.optionalKey(VersionDownload),
	/** For its owner. */
	reports: Schema.optionalKey(VersionReports),
})
export type InstanceVersion = typeof InstanceVersion.Type

/** A share as one of its people sees it. */
export const Share = Schema.Struct({
	ownerId: Schema.String,
	name: Schema.String,
	/** The URL of an uploaded image. Null for an icon editor icon, which `iconConfig` holds. */
	icon: Nullable(Schema.String),
	iconConfig: Nullable(IconConfig),
	quarantine: Schema.Boolean,
	/** Someone other than the owner joined it once. */
	installedOnce: Schema.Boolean,
	/** False while the caller's invite waits for an answer. */
	joined: Schema.Boolean,
	/** For a player, the server they came through, which the App adds to the instance's list. */
	linkedServer: Nullable(LinkedServer),
	/** Null for a player and a pending invitee: they get the content, not who it is shared with. */
	users: Schema.NullOr(InstanceUsers),
	/** The newest ready version, or the one uploading before any is. Null when quarantined too. */
	latest: Schema.NullOr(InstanceVersion),
})
export type Share = typeof Share.Type

/**
 * A push's answer: the version it made and, while that is not ready, where its files go. Not the
 * manifest, which the pusher just sent.
 */
export const CreatedVersion = Schema.Struct({
	version: I32,
	/** Its files are on the stores already, so members can install it. */
	ready: Schema.Boolean,
	upload: Schema.optionalKey(VersionUpload),
})
export type CreatedVersion = typeof CreatedVersion.Type

/**
 * A push, whole. Its attachment is, in this order: each distinct object's hash as 32 raw bytes,
 * sorted; each one's size as a little-endian u32, in the same order; a `VersionPreview`; and the
 * `VersionManifest`, both as JSON. A push of the same files as a version still uploading resumes
 * it.
 */
export const NewInstanceVersion = Schema.Struct({
	/** The version it changes, which must be the share's latest. 0 for a first version. */
	base: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
	/** The SHA-256 of the attachment's hashes and sizes. */
	versionHash: Sha256,
	/** How many objects the attachment lists. */
	objects: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_VERSION_FILES })),
	/** The preview's length in bytes. */
	preview: U32,
	/** Copies of the manifest's, so listing shares reads no manifest. */
	gameVersion: Text(),
	loader: VersionContent.fields.loader,
	/** What the share is called from now on. */
	name: Text(),
	/** Absent keeps the share's icon. */
	icon: Schema.optionalKey(ShareIcon),
	/** The owner's Core that runs a server of this share, which then holds its files. */
	serverCore: Schema.optionalKey(Text(64)),
})
export type NewInstanceVersion = typeof NewInstanceVersion.Type

export const Invite = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	instanceIcon: Nullable(Schema.String),
	instanceIconConfig: Nullable(IconConfig),
	inviter: Nullable(Inviter),
	managers: Schema.Array(InviteManager),
	/** Empty for a server's link: players never see the share's members. */
	instanceUsers: Schema.Array(InviteUser),
	/** The latest ready version, whose `VersionPreview` comes beside it. */
	version: Schema.NullOr(I32),
})
export type Invite = typeof Invite.Type

export const FaultKind = Schema.Literals([
	/** The bytes did not hash to their object: the Core's fault. */
	'object',
	/** They decrypted to another file: the manifest's, which only a new push fixes. */
	'content',
])
export type FaultKind = typeof FaultKind.Type

export const StoredVersion = Schema.Struct({
	version: I32,
	created: Schema.String,
	bytes: Count,
	ready: Schema.Boolean,
	/** The latest ready version, which members install. It cannot be deleted. */
	current: Schema.Boolean,
})
export type StoredVersion = typeof StoredVersion.Type

export const StoredShare = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** It is on someone else's Core, so it counts against the allowance. */
	counted: Schema.Boolean,
	/** What it counts against the allowance, 0 when not counted. */
	used: Count,
	/** What its kept versions take, counted or not. */
	size: Count,
	/** The account's own Cores holding it. */
	cores: Schema.Array(Schema.String),
	/** Newest first. */
	versions: Schema.Array(StoredVersion),
})
export type StoredShare = typeof StoredShare.Type

export const ShareStorage = Schema.Struct({
	used: Count,
	allowance: Count,
	/** Only the shares the account owns. */
	shares: Schema.Array(StoredShare),
})
export type ShareStorage = typeof ShareStorage.Type

export const OutsideAddress = Schema.Struct({
	ip: Schema.String.check(Schema.isMaxLength(45), Schema.isPattern(/^[\da-f.:]+$/i)),
	port: Port,
})
export type OutsideAddress = typeof OutsideAddress.Type

/**
 * What a write to a server's players tells the backend about the server: the share it follows,
 * the name its players see, and where they join it.
 */
export const FollowedShare = Schema.Struct({
	instanceId: Text(64),
	name: Text(),
	/** The server's game port on its Core. */
	port: Port,
	/**
	 * Where the Core's router opened it on the internet. Null while it has not, which keeps the
	 * last one known.
	 */
	outside: Nullable(OutsideAddress),
})
export type FollowedShare = typeof FollowedShare.Type

const ServerRef = { coreId: Schema.String, serverId: Schema.String }

/** Everything an App shows of the account before anyone opens a page. */
export const Account = Schema.Struct({
	user: User,
	/** The main one first. */
	minecraftAccounts: Schema.Array(LinkedMinecraftAccount),
	/** Only what the account chose, without the defaults. */
	preferences: PreferencesUpdate,
	friends: Schema.Array(Friendship),
	blocked: Schema.Array(SearchUser),
	/** The unread ones, newest first, at most 100. */
	notifications: Schema.Array(Notification),
	/** Nobody else is told where a Core is. */
	cores: Schema.Array(ListedCore),
	/**
	 * Every share the account can install: its own, those it joined, and those of servers it plays
	 * on. Not quarantined ones, nor ones without a ready version. None while it may not share.
	 */
	shares: Schema.Array(SharedInstanceSummary),
})
export type Account = typeof Account.Type

const SqlValue = Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))

export const SqlAnswer = Schema.Struct({
	rows: Schema.Array(Schema.Record(Schema.String, SqlValue)),
	changes: Count,
})
export type SqlAnswer = typeof SqlAnswer.Type

/**
 * Who a session signed in. The backend gives it its fields (`apps/backend/src/common/auth.ts`);
 * no caller sees it.
 */
// biome-ignore lint/suspicious/noEmptyInterface: the backend augments it with its fields.
export interface SignedInAccount {}
export class CurrentAccount extends Context.Service<CurrentAccount, SignedInAccount>()(
	'@amberite/contracts/backend/CurrentAccount',
) {}

/** The Core a Core key belongs to, as the backend reads it. */
// biome-ignore lint/suspicious/noEmptyInterface: the backend augments it with its fields.
export interface SignedInCore {}
export class CurrentCore extends Context.Service<CurrentCore, SignedInCore>()(
	'@amberite/contracts/backend/CurrentCore',
) {}

/** Calls made with a session, sent as `authorization: Bearer <session>`. */
export class AccountAuth extends RpcMiddleware.Service<AccountAuth, { provides: CurrentAccount }>()(
	'amberite/AccountAuth',
	{ error: Schema.Union([InvalidCredentials, AccountLocked]) },
) {}

/** Calls a paired Core makes with its key, sent as `authorization: Bearer <key>`. */
export class CoreAuth extends RpcMiddleware.Service<CoreAuth, { provides: CurrentCore }>()(
	'amberite/CoreAuth',
	{ error: Schema.Union([InvalidCredentials, CoreRemoved]) },
) {}

/**
 * The dev runner's calls: only on a local dev backend, from this machine, with its secret in
 * `x-local-dev-secret`. Anything else gets `NotFound`, as if the call did not exist.
 */
export class DevAuth extends RpcMiddleware.Service<DevAuth>()('amberite/DevAuth', {
	error: NotFound,
}) {}

const ShareId = { id: Schema.String }

const ShareUpdate = { name: Schema.optionalKey(Text()), icon: Schema.optionalKey(ShareIcon) }

const PushRefused = Schema.Union([
	NotFound,
	Forbidden,
	InvalidInput,
	LimitReached,
	NoStorage,
	PushInFlight,
	Conflict,
])
const ShareVersionId = { id: Schema.String, version: I32 }

/** Calls anyone may make. Some read a credential from the `authorization` header themselves. */
export const PublicRpcs = RpcGroup.make(
	/** Answers once the backend reaches its database. */
	Rpc.make('CheckHealth'),
	/** Sent with the Core's key before approval makes it a Core's key. */
	Rpc.make('PollSignIn', {
		success: SignInStatus,
		error: Schema.Union([InvalidCredentials, CodeExpired, AccountLocked]),
	}),
	/** Sent with a session past its expiry but not its refresh expiry. */
	Rpc.make('RefreshSession', {
		success: AuthSession,
		error: Schema.Union([InvalidCredentials, AccountLocked]),
	}),
	Rpc.make('RequestSignInCode', {
		payload: NewSignInCode,
		success: SignInCode,
		error: Schema.Union([InvalidInput, AlreadySignedIn, RateLimited]),
	}),
	/** Attaches the `VersionPreview` of `version`. */
	Rpc.make('GetInvite', {
		payload: { id: Schema.String },
		success: Invite,
		error: NotFound,
	}),
	Rpc.make('SearchUsers', {
		payload: { query: Schema.String },
		success: Schema.Array(SearchUser),
	}),
	/** Anyone may see a profile. */
	Rpc.make('GetUsers', { payload: { ids: IdList }, success: Schema.Array(User) }),
	/** By id or a linked Minecraft account's name. */
	Rpc.make('GetUser', { payload: { id: Schema.String }, success: User, error: NotFound }),
	/** Signs in to the account the Minecraft account is linked to, or makes one for it. */
	Rpc.make('SignInWithMinecraft', {
		payload: { proof: MinecraftProof },
		success: Schema.Struct({
			session: AuthSession,
			/** The account was made just now. */
			created: Schema.Boolean,
		}),
		error: Schema.Union([ProofRefused, AccountLocked]),
	}),
)

/** Calls made with an account's session. */
export const AccountRpcs = RpcGroup.make(
	/**
	 * The whole account at once. The main socket sends the same on opening, and then only what
	 * changes, so an App asks only while it has no socket.
	 */
	Rpc.make('GetAccount', { success: Account }),
	/** What the code a Core shows would sign in, before the owner approves it. */
	Rpc.make('LookUpSignInCode', {
		payload: { code: Schema.String.check(Schema.isBetweenLength(1, 32)) },
		success: Schema.Struct({ name: Schema.String }),
		error: Schema.Union([WrongCode, CodeExpired, RateLimited]),
	}),
	Rpc.make('ApproveSignInCode', {
		payload: { code: Schema.String.check(Schema.isBetweenLength(1, 32)) },
		success: Schema.Struct({ id: Schema.String, name: Schema.String }),
		error: Schema.Union([WrongCode, CodeExpired, RateLimited, Forbidden]),
	}),
	/**
	 * Everything needed to connect to a Core. With a `dialer` it asks the Core to dial that back,
	 * and answers where the Core listens.
	 */
	Rpc.make('ReachCore', {
		payload: { id: Schema.String, dialer: Schema.NullOr(Dialer) },
		success: ReachedCore,
		error: Schema.Union([NotFound, Unavailable]),
	}),
	Rpc.make('RemoveCore', { payload: { id: Schema.String }, error: NotFound }),
	/**
	 * The share, and all of it the caller may see. Pending invitees may read it too, to preview the
	 * invite. Attaches the latest version's `VersionManifest`, unless that version is `have`.
	 */
	Rpc.make('GetShare', {
		payload: { ...ShareId, have: Schema.optionalKey(I32) },
		success: Share,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	/** Renames the share or changes its icon. What is absent stays. */
	Rpc.make('UpdateShare', {
		payload: { ...ShareId, ...ShareUpdate },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	/** Its files go once no version names them. */
	Rpc.make('DeleteSharedInstance', {
		payload: ShareId,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('InviteInstanceUsers', {
		payload: { ...ShareId, userIds: IdList },
		/** `failed` are the ids it could not invite. */
		success: Schema.Struct({ failed: Schema.Array(Schema.String), users: InstanceUsers }),
		error: Schema.Union([NotFound, Forbidden, LimitReached]),
	}),
	/**
	 * The owner removes anyone; a member may remove only themselves, which also leaves the
	 * servers they played it through. Answers who is left, to the owner.
	 */
	Rpc.make('RemoveInstanceUsers', {
		payload: { ...ShareId, userIds: IdList },
		success: Schema.NullOr(InstanceUsers),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Makes an invite link. `replaces` is one that goes in the same write. */
	Rpc.make('CreateInvite', {
		payload: {
			...ShareId,
			...NewInviteLink.fields,
			replaces: Schema.optionalKey(Schema.String),
		},
		success: Schema.Struct({ id: Schema.String, users: InstanceUsers }),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Joins, and answers as `GetShare` does. Someone who reads the share already just reads it. */
	Rpc.make('AcceptPendingInvite', {
		payload: ShareId,
		success: Share,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('DeclinePendingInvite', { payload: ShareId, error: NotFound }),
	/** Joins, and answers as `GetShare` does. Someone in the share already just reads it. */
	Rpc.make('AcceptInvite', {
		payload: { ...ShareId, inviteId: Schema.String },
		success: Share,
		error: Schema.Union([NotFound, Forbidden, InvalidInput, LimitReached]),
	}),
	Rpc.make('DeleteInvite', {
		payload: { ...ShareId, inviteId: Schema.String },
		success: InstanceUsers,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Pushes a version, making the share when it is its first. */
	Rpc.make('CreateVersion', {
		payload: { ...ShareId, ...NewInstanceVersion.fields },
		success: CreatedVersion,
		error: PushRefused,
	}),
	/** Not the current version, which members install. */
	Rpc.make('DeleteVersion', {
		payload: ShareVersionId,
		error: Schema.Union([NotFound, Forbidden, Conflict]),
	}),
	/** A member got bad bytes of a version from `coreId`. */
	Rpc.make('ReportVersion', {
		payload: { ...ShareVersionId, coreId: Text(64), kind: FaultKind },
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	Rpc.make('GetShareStorage', { success: ShareStorage }),
	/** The caller's own, or anyone's for a moderator. */
	Rpc.make('GetBlacklistStatus', {
		payload: { userId: Schema.String },
		success: Schema.Struct({ blacklisted: Schema.Boolean }),
		error: Forbidden,
	}),
	/** This and the next two are for moderators only. */
	Rpc.make('BlacklistUsers', { payload: { userIds: IdList }, error: Forbidden }),
	Rpc.make('UnblacklistUsers', { payload: { userIds: IdList }, error: Forbidden }),
	Rpc.make('DeleteModeratedFile', {
		payload: { ...ShareVersionId, file: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** The players of a server on one of the caller's Cores. */
	Rpc.make('ListPlayers', {
		payload: ServerRef,
		success: InstanceUsers,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('InvitePlayers', {
		payload: { ...ServerRef, ...FollowedShare.fields, userIds: IdList },
		success: Schema.Struct({ failed: Schema.Array(Schema.String) }),
		error: Schema.Union([NotFound, Forbidden, LimitReached]),
	}),
	Rpc.make('RemovePlayers', {
		payload: { ...ServerRef, userIds: IdList },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Makes an invite link to the server. `replaces` is one that goes in the same write. */
	Rpc.make('CreatePlayerLink', {
		payload: {
			...ServerRef,
			...FollowedShare.fields,
			...NewInviteLink.fields,
			replaces: Schema.optionalKey(Schema.String),
		},
		success: Schema.Struct({ id: Schema.String }),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('DeletePlayerLink', {
		payload: { ...ServerRef, inviteId: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Sends a request to a user, by id or a linked Minecraft account's name, or accepts theirs. */
	Rpc.make('AddFriend', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden, Conflict]),
	}),
	/** Removes a friend, or declines or cancels a request. */
	Rpc.make('RemoveFriend', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('BlockUser', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Conflict]),
	}),
	Rpc.make('UnblockUser', { payload: { id: Schema.String }, error: NotFound }),
	/** The caller's own profile. */
	Rpc.make('EditUser', {
		payload: { id: Schema.String, ...UserUpdate.fields },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	Rpc.make('DeleteUser', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('GetPreferences', {
		payload: { id: Schema.String },
		success: UserPreferences,
		error: Forbidden,
	}),
	Rpc.make('EditPreferences', {
		payload: { id: Schema.String, ...PreferencesUpdate.fields },
		success: UserPreferences,
		error: Forbidden,
	}),
	Rpc.make('ChangeAvatar', {
		payload: {
			id: Schema.String,
			/** `png`, `jpg`, `jpeg`, `gif` or `webp`. */
			ext: Schema.String,
			image: Schema.Uint8Array.check(Schema.isMaxLength(512 * 1024)),
		},
		error: Schema.Union([Forbidden, InvalidInput]),
	}),
	Rpc.make('RemoveAvatar', { payload: { id: Schema.String }, error: Forbidden }),
	Rpc.make('ReadNotification', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('DeleteNotification', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('ReadNotifications', { payload: { ids: IdList } }),
	Rpc.make('DeleteNotifications', { payload: { ids: IdList } }),
	/** Ends the session that calls it. */
	Rpc.make('LogOut'),
	Rpc.make('ListSessions', { success: Schema.Array(UserSession) }),
	Rpc.make('DeleteSession', { payload: { id: Schema.String }, error: NotFound }),
	/**
	 * Links Minecraft accounts, or brings the names of linked ones up to date. Answers the ids
	 * that belong to someone else's Amberite account, which stay there.
	 */
	Rpc.make('LinkMinecraftAccounts', {
		payload: {
			proofs: Schema.Array(MinecraftProof).check(Schema.isMaxLength(MAX_PROOFS)),
		},
		success: Schema.Struct({ taken: Schema.Array(Schema.String) }),
		error: Schema.Union([ProofRefused, LimitReached]),
	}),
	/** Not the main one. The Minecraft account can then sign in to an account of its own. */
	Rpc.make('UnlinkMinecraftAccount', {
		payload: { id: MinecraftId },
		error: Schema.Union([NotFound, Conflict]),
	}),
	/** Its name becomes the username. */
	Rpc.make('SetMainMinecraftAccount', { payload: { id: MinecraftId }, error: NotFound }),
	Rpc.make('GetCurrentUser', { success: User }),
	/** Admins only, for the rest of this group. */
	Rpc.make('LockUser', {
		payload: { id: Schema.String, reason: Schema.String.check(Schema.isBetweenLength(1, 65536)) },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	Rpc.make('UnlockUser', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('RevokeUserSessions', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
).middleware(AccountAuth)

/** Calls a paired Core makes with its key. A Core acts for its owner on shares of its servers. */
const CoreRpcs = RpcGroup.make(
	Rpc.make('ReportState', { payload: StateReport, error: InvalidInput }),
	/** Answers what to drop and what to pull. */
	Rpc.make('ReportStorage', { payload: StorageReport, success: StorageAnswer }),
	/** For the servers' whitelists. */
	Rpc.make('ListPlayerAccounts', { success: PlayerAccounts }),
	/** The server is gone: its players and links go too, and with `shareId` its share. */
	Rpc.make('ForgetPlayers', {
		payload: { serverId: Text(64), shareId: Nullable(Text(64)) },
	}),
	/** Leaves the owner's account. The key stops working. */
	Rpc.make('LeaveAccount'),
	Rpc.make('CreateServerShare', {
		payload: {
			name: Text(),
			/** The server whose share this is. */
			serverId: Text(64),
		},
		success: Schema.Struct({ id: Schema.String }),
		error: Schema.Union([Forbidden, LimitReached]),
	}),
	Rpc.make('UpdateServerShare', {
		payload: { ...ShareId, ...ShareUpdate },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	Rpc.make('DeleteServerShare', { payload: ShareId, error: Schema.Union([NotFound, Forbidden]) }),
	Rpc.make('CreateServerShareVersion', {
		payload: { ...ShareId, ...NewInstanceVersion.fields },
		success: CreatedVersion,
		error: PushRefused,
	}),
	/** The latest version of a share the owner reads. Attaches its `VersionManifest`. */
	Rpc.make('GetLatestShareVersion', {
		payload: ShareId,
		success: InstanceVersion,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
).middleware(CoreAuth)

/** The dev runner's calls, on a local dev backend only. */
const DevRpcs = RpcGroup.make(
	/**
	 * Signs in a scenario account, making it on first use with a Minecraft account of that name.
	 * Never a real account.
	 */
	Rpc.make('Session', {
		payload: { username: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,39}$/)) },
		success: AuthSession,
		error: Forbidden,
	}),
	/** Runs one statement on the backend's database. */
	Rpc.make('Sql', {
		payload: {
			sql: Schema.String.check(Schema.isBetweenLength(1, 100_000)),
			params: Schema.Array(SqlValue),
		},
		success: SqlAnswer,
		error: InvalidInput,
	}),
).middleware(DevAuth)

/** Every call the backend answers. */
export const BackendRpcs = PublicRpcs.merge(AccountRpcs, CoreRpcs, DevRpcs)

// The App holds the socket at `Paths.mainSocket` open while signed in. Messages are JSON, one per
// frame, in these shapes.

/** An account's id. */
export const UserId = Schema.String
export type UserId = typeof UserId.Type

/** The parts of an account that changed, as they are now. */
export const AccountChange = Schema.Struct(Struct.map(Account.fields, Schema.optionalKey))
export type AccountChange = typeof AccountChange.Type

/** What of a share changed: who is in it and how it looks, or its versions. */
export const ShareList = Schema.Literals(['users', 'versions'])
export type ShareList = typeof ShareList.Type

/** What the backend sends the App. */
export const MainServerMessage = Schema.Union([
	/** A friend's presence changed. */
	Schema.TaggedStruct('StatusUpdate', { status: UserStatus }),
	Schema.TaggedStruct('UserOffline', { id: UserId }),
	/** Every online friend's presence, on connecting. */
	Schema.TaggedStruct('FriendStatuses', { statuses: Schema.Array(UserStatus) }),
	/** What changed of the account, by any of its installations: all of it on connecting. */
	Schema.TaggedStruct('AccountChanged', { account: AccountChange }),
	Schema.TaggedStruct('FriendRequest', { from: UserId }),
	Schema.TaggedStruct('FriendRequestRejected', { from: UserId }),
	Schema.TaggedStruct('Notified', { notification: Notification }),
	/** A share the account is in changed. */
	Schema.TaggedStruct('SharedInstanceChanged', {
		sharedInstanceId: Schema.String,
		list: ShareList,
		/** How the account's list shows it now: null once it left the list, absent when unchanged. */
		summary: Schema.optionalKey(Schema.NullOr(SharedInstanceSummary)),
	}),
])
export type MainServerMessage = typeof MainServerMessage.Type

/** What the App sends the backend. */
export const MainClientMessage = Schema.Union([
	/** What the account plays now, or null. */
	Schema.TaggedStruct('StatusUpdate', { profileName: Schema.NullOr(Schema.String) }),
	/** Asks for the whole account again, in case a message was lost. At most once a minute. */
	Schema.TaggedStruct('Refresh', {}),
])
export type MainClientMessage = typeof MainClientMessage.Type

/**
 * What stays plain HTTP: sockets the Durable Objects hold (with hibernation, which keeps idle
 * sockets free) and images an `<img>` loads. The ticket keys' static file is `TicketKeysApi`.
 */
export const Paths = {
	rpc: '/rpc',
	/** A Core waits here, with its key, until the owner approves its code: a `null` message. */
	waitForSignIn: '/core/auth/wait',
	/** A paired Core keeps this socket open: `CoreMessage`s in, `Introduced`s out. */
	linkCore: '/core/link',
	/**
	 * The App's one socket to the backend, opened with its session as a bearer token and
	 * `?playing=<instance>` in a game: `MainServerMessage`s in, `MainClientMessage`s out.
	 */
	mainSocket: '/_internal/launcher_socket',
} as const
