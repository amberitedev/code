/**
 * The backend's contract: accounts, friends, Cores and shares. Every call is an Effect RPC at
 * `POST /rpc`, JSON, one call per request. Only sockets and images stay plain HTTP (`Paths`).
 */
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Struct from 'effect/Struct'
import { Rpc, RpcGroup, RpcMiddleware } from 'effect/rpc'

import { IconConfig } from '@modrinth/content-management'

import { MAX_VERSION_FILES, PUSH_BATCH_FILES } from './limits'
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
	'twoFactor',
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
	twoFactor: 'User does not have 2FA enabled',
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
	'membersOnly',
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
	staffAccount: 'Cannot lock or reset credentials of a staff account',
	notModerator: 'Moderator access is required',
	scenarioLogin: 'Scenario login cannot access a real account',
	accountLocked: 'Your account is locked and cannot perform this action',
	notOwner: 'Only the owner can change this shared instance',
	quarantined: 'Shared instance is quarantined',
	sharingBlocked: 'This account cannot use sharing',
	accessRevoked: 'Shared instance access was revoked',
	membersOnly: 'Only members see who an instance is shared with',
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
	'twoFactorOn',
	'emailTaken',
	'emailTakenSignIn',
	'alreadyFriends',
	'friendAcceptOwn',
	'friendRequestExists',
	'blockSelf',
	'versionCurrent',
	'versionUploading',
])
const ConflictText: Record<typeof ConflictReason.Type, string> = {
	twoFactorOn: 'User already has 2FA enabled on their account!',
	emailTaken: 'Email is already registered on Modrinth.',
	emailTakenSignIn:
		"Email is already registered on Modrinth. Try 'Forgot password' to access your account.",
	alreadyFriends: 'You are already friends with this user!',
	friendAcceptOwn: 'You cannot accept your own friend request!',
	friendRequestExists: 'A friend request already exists. Please try again.',
	blockSelf: 'You cannot block yourself',
	versionCurrent: 'The current version cannot be deleted.',
	versionUploading: 'This version is still uploading.',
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
	reason: Schema.Literals(['attempts', 'wrongCodes', 'codeRequests']),
	minutes: Schema.optional(Count),
	message: Schema.String,
}) {
	static attempts() {
		return new RateLimited({
			reason: 'attempts',
			message: 'Too many authentication attempts. Try again in a minute.',
		})
	}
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

/** Something the backend relies on is down or not set up, such as mail or a Core. */
export const UnavailableReason = Schema.Literals([
	'noMail',
	'noCaptcha',
	'coreOffline',
	'noTicketKey',
])
const UnavailableText: Record<typeof UnavailableReason.Type, string> = {
	noMail: 'Email delivery is not configured',
	noCaptcha: 'Captcha verification is not configured',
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
	reason: Schema.Literals(['files', 'shareGigabytes', 'storageGigabytes']),
	limit: Count,
	message: Schema.String,
}) {
	static files(limit: number) {
		return new LimitReached({
			reason: 'files',
			limit,
			message: `A shared instance can hold at most ${limit} files`,
		})
	}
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

export class UsernameTaken extends Schema.TaggedError<UsernameTaken>()('UsernameTaken', {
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
	UsernameTaken,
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

/** An uploaded image, at most 256 KiB. */
const IconImage = Schema.Uint8Array.check(Schema.isMaxLength(256 * 1024))

export const Role = Schema.Literals(['developer', 'moderator', 'admin'])
export type Role = typeof Role.Type

export const UserLock = Schema.Struct({
	lockedBy: Schema.String,
	reason: Schema.String,
	created: Schema.String,
})
export type UserLock = typeof UserLock.Type

/** A profile. The fields from `email` on are the account's own, null for anyone else. */
export const User = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatarUrl: Nullable(Schema.String),
	bio: Nullable(Schema.String),
	created: Schema.String,
	role: Role,
	email: Nullable(Schema.String),
	emailVerified: Nullable(Schema.Boolean),
	hasPassword: Nullable(Schema.Boolean),
	hasTotp: Nullable(Schema.Boolean),
	allowFriendRequests: Nullable(Schema.Boolean),
	/** For a moderator, when the account is locked. */
	lock: Schema.optionalKey(Schema.NullOr(UserLock)),
})
export type User = typeof User.Type

export const SearchUser = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatarUrl: Nullable(Schema.String),
})
export type SearchUser = typeof SearchUser.Type

/** A name an account can have. The backend decodes it and refuses with the check's message. */
export const Username = Schema.String.check(
	Schema.isPattern(/^[a-zA-Z0-9._-]{1,39}$/, {
		message: 'Username must contain 1 to 39 letters, numbers, dots, underscores, or hyphens',
	}),
)

/** An address an account can use. */
export const Email = Schema.String.check(
	Schema.isMaxLength(254, { message: 'Invalid email address!' }),
	Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: 'Invalid email address!' }),
)

/** A password of a length the backend takes. It also scores its strength. */
export const Password = Schema.String.check(
	Schema.isMinLength(8, { message: 'Password must be at least 8 characters' }),
	Schema.isMaxLength(256, { message: 'Password must be at most 256 characters' }),
)

export const NewAccount = Schema.Struct({
	username: Schema.String.check(Schema.isBetweenLength(1, 39)),
	/** Its length and strength are the backend's to check, which refuses a weak one. */
	password: Schema.String,
	email: Schema.String.check(Schema.isBetweenLength(1, 254)),
	accountConsent: Schema.optionalKey(Schema.Boolean),
	/** Also issue the App a session of its own. */
	appSession: Schema.optionalKey(Schema.Boolean),
})
export type NewAccount = typeof NewAccount.Type

export const LoginCredentials = Schema.Struct({
	/** The username or the email. */
	username: Schema.String.check(Schema.isBetweenLength(1, 254)),
	password: Schema.String.check(Schema.isBetweenLength(1, 256)),
	appSession: Schema.optionalKey(Schema.Boolean),
})
export type LoginCredentials = typeof LoginCredentials.Type

export const TwoFactorLogin = Schema.Struct({
	code: Schema.String.check(Schema.isBetweenLength(1, 1024)),
	flow: Schema.String.check(Schema.isBetweenLength(1, 1024)),
	appSession: Schema.optionalKey(Schema.Boolean),
})
export type TwoFactorLogin = typeof TwoFactorLogin.Type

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
	/** The App's own session, when it asked for one. */
	appSession: Schema.optionalKey(Schema.String),
})
export type AuthSession = typeof AuthSession.Type

/** The account has two-factor on: `LogInTwoFactor` finishes the sign-in with `flow`. */
export const TwoFactorChallenge = Schema.TaggedStruct('TwoFactorChallenge', {
	flow: Schema.String,
})
export type TwoFactorChallenge = typeof TwoFactorChallenge.Type

export const LoginAnswer = Schema.Union([
	Schema.TaggedStruct('SignedIn', { session: AuthSession }),
	TwoFactorChallenge,
])
export type LoginAnswer = typeof LoginAnswer.Type

export const PasswordUpdate = Schema.Struct({
	/** A reset email's flow, for a caller signed out. */
	flow: Schema.optionalKey(Schema.String),
	oldPassword: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 256))),
	/** Absent removes the password. */
	newPassword: Schema.optionalKey(Schema.String),
})
export type PasswordUpdate = typeof PasswordUpdate.Type

export const TwoFactorSecret = Schema.Struct({
	/** Base32, for the authenticator. */
	secret: Schema.String,
	flow: Schema.String,
})
export type TwoFactorSecret = typeof TwoFactorSecret.Type

export const BackupCodes = Schema.Struct({
	backupCodes: Schema.Array(Schema.String),
})
export type BackupCodes = typeof BackupCodes.Type

const Code = Schema.String.check(Schema.isBetweenLength(1, 1024))

export const UserFriend = Schema.Struct({
	id: Schema.String,
	friendId: Schema.String,
	/** False while the request waits for an answer. */
	accepted: Schema.Boolean,
	created: Schema.String,
})
export type UserFriend = typeof UserFriend.Type

export const UserUpdate = Schema.Struct({
	username: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,39}$/))),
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
	/** Every version the store holds whole. */
	versions: Schema.Array(HeldVersion).check(Schema.isMaxLength(10_000)),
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

export const Listener = Schema.Struct({
	candidates: Candidates,
})
export type Listener = typeof Listener.Type

/** What the backend sends a Core on its link socket: a device to dial back. */
export const Introduction = Schema.Struct({
	/** Names the answer. */
	request: Schema.String,
	dialer: Dialer,
})
export type Introduction = typeof Introduction.Type

/** What a Core answers on its link socket: where it listens for the device. */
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

export const SharedInstance = Schema.Struct({
	name: Schema.String,
	/** The URL of an uploaded image. Null for an icon editor icon, which `iconConfig` holds. */
	icon: Nullable(Schema.String),
	iconConfig: Nullable(IconConfig),
	quarantine: Schema.Boolean,
	/** Someone other than the owner joined it once. */
	installedOnce: Schema.Boolean,
	/** For a player, the server they came through, which the App adds to the instance's list. */
	linkedServer: Nullable(LinkedServer),
})
export type SharedInstance = typeof SharedInstance.Type

export const JoinType = Schema.Literals(['owner', 'invite', 'link'])
export type JoinType = typeof JoinType.Type

export const InstanceUser = Schema.Struct({
	id: Schema.String,
	/** Null while the invite is pending. */
	joinedAt: Nullable(Schema.String),
	joinType: JoinType,
	lastPlayed: Nullable(Schema.String),
})
export type InstanceUser = typeof InstanceUser.Type

export const InstanceUsers = Schema.Struct({
	users: Schema.Array(InstanceUser),
	/** Invite links that still work. */
	tokens: U32,
})
export type InstanceUsers = typeof InstanceUsers.Type

export const InviteLink = Schema.Struct({
	id: Schema.String,
	expiration: Schema.String,
	/** 0 for no limit. */
	maxUses: U32,
	uses: U32,
})
export type InviteLink = typeof InviteLink.Type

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
	/**
	 * The file's own key. Absent for content files, whose key derives from `sha256`, and in an
	 * invite's preview, which carries no keys.
	 */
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

/** A version as the backend stores it. Past `MAX_VERSION_FILES` files a push is refused. */
export const VersionManifest = Schema.Struct({
	content: VersionContent,
	/** The hash of its sorted distinct object hashes, which names it on the stores. */
	versionHash: Sha256,
	externalFiles: Schema.Array(ExternalFile),
})
export type VersionManifest = typeof VersionManifest.Type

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

/** One version of a share. */
export const InstanceVersion = Schema.Struct({
	manifest: VersionManifest,
	version: I32,
	/** Its files are on the stores, so members can install it. */
	ready: Schema.Boolean,
	/** For a member, once it is ready and has files. */
	download: Schema.optionalKey(VersionDownload),
	/** For its owner, while it is not ready. */
	upload: Schema.optionalKey(VersionUpload),
	/** For its owner. */
	reports: Schema.optionalKey(VersionReports),
})
export type InstanceVersion = typeof InstanceVersion.Type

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

/** Files of one push request. */
const PushFiles = Schema.Array(ExternalFile).check(Schema.isMaxLength(PUSH_BATCH_FILES))
/** A push's requests before its last: enough for `MAX_VERSION_FILES` files. */
const PushBatch = Schema.Int.check(
	Schema.isBetween({ minimum: 0, maximum: Math.ceil(MAX_VERSION_FILES / PUSH_BATCH_FILES) - 1 }),
)

/**
 * Files of a push too large for one request, sent before its last, numbered from 0. Sending a
 * batch again replaces it.
 */
export const VersionFiles = Schema.Struct({
	/** The version the files belong to. */
	versionHash: Sha256,
	batch: PushBatch,
	files: PushFiles,
})
export type VersionFiles = typeof VersionFiles.Type

/**
 * A push, or its last request. The files `batches` earlier `VersionFiles` carried come first,
 * then `files`; a push that fits sends them all here. One with the same files as a version still
 * uploading resumes it.
 */
export const NewInstanceVersion = Schema.Struct({
	content: VersionContent,
	versionHash: Sha256,
	files: PushFiles,
	batches: PushBatch,
	/** The owner's Core that runs a server of this share, which then holds its files. */
	serverCore: Schema.optionalKey(Text(64)),
})
export type NewInstanceVersion = typeof NewInstanceVersion.Type

export const Invite = Schema.Struct({
	instanceId: Schema.String,
	instanceName: Schema.String,
	instanceIcon: Nullable(Schema.String),
	instanceIconConfig: Nullable(IconConfig),
	/** Empty while no version is ready. */
	gameVersion: Schema.String,
	loaderVersion: Schema.String,
	inviter: Nullable(Inviter),
	managers: Schema.Array(InviteManager),
	/** Empty for a server's link: players never see the share's members. */
	instanceUsers: Schema.Array(InviteUser),
	/** With `version`: the latest ready version, without file keys or download. */
	version: Schema.optionalKey(InstanceVersion),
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

export const EmailKind = Schema.Literals(['verify_email', 'reset_password'])
export type EmailKind = typeof EmailKind.Type

export const OutboxEmail = Schema.Struct({
	id: Schema.String,
	recipient: Schema.String,
	kind: EmailKind,
	flow: Schema.String,
	created: Schema.String,
})
export type OutboxEmail = typeof OutboxEmail.Type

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
	Rpc.make('GetInvite', {
		payload: {
			id: Schema.String,
			/** Adds the latest ready version. */
			version: Schema.optionalKey(Schema.Boolean),
		},
		success: Invite,
		error: NotFound,
	}),
	Rpc.make('SearchUsers', {
		payload: { query: Schema.String },
		success: Schema.Array(SearchUser),
	}),
	/** Anyone may see a profile. */
	Rpc.make('GetUsers', { payload: { ids: IdList }, success: Schema.Array(User) }),
	/** By id or username. */
	Rpc.make('GetUser', { payload: { id: Schema.String }, success: User, error: NotFound }),
	Rpc.make('CreateAccount', {
		payload: NewAccount,
		success: AuthSession,
		error: Schema.Union([InvalidInput, UsernameTaken, Conflict, Unavailable, RateLimited]),
	}),
	/** Checks a sign-up without making the account. */
	Rpc.make('ValidateNewAccount', {
		payload: NewAccount,
		error: Schema.Union([InvalidInput, UsernameTaken, Conflict]),
	}),
	Rpc.make('LogIn', {
		payload: LoginCredentials,
		success: LoginAnswer,
		error: Schema.Union([InvalidCredentials, AccountLocked, RateLimited, Unavailable]),
	}),
	Rpc.make('LogInTwoFactor', {
		payload: TwoFactorLogin,
		success: AuthSession,
		error: Schema.Union([InvalidCredentials, AccountLocked, RateLimited]),
	}),
	Rpc.make('RequestPasswordReset', {
		payload: { username: Schema.String.check(Schema.isBetweenLength(1, 254)) },
		error: Schema.Union([Unavailable, RateLimited]),
	}),
	/** Sent with a session, or signed out with a reset email's `flow`. */
	Rpc.make('ChangePassword', {
		payload: PasswordUpdate,
		error: Schema.Union([InvalidInput, InvalidCredentials, AccountLocked, RateLimited]),
	}),
	Rpc.make('VerifyEmail', { payload: { flow: Code }, error: InvalidInput }),
)

/** Calls made with an account's session. */
export const AccountRpcs = RpcGroup.make(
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
	Rpc.make('ListCores', { success: Schema.Array(ListedCore) }),
	/** A session ticket for the Core, which it trades for a session of its own. */
	Rpc.make('IssueTicket', {
		payload: { id: Schema.String },
		success: Schema.Struct({ ticket: Schema.String }),
		error: Schema.Union([NotFound, Unavailable]),
	}),
	/** Asks the Core to dial `dialer` back, and answers where the Core listens. */
	Rpc.make('Introduce', {
		payload: { id: Schema.String, dialer: Dialer },
		success: Listener,
		error: Schema.Union([NotFound, Unavailable]),
	}),
	Rpc.make('RemoveCore', { payload: { id: Schema.String }, error: NotFound }),
	/**
	 * Every share the caller can install: their own, those they joined, and those of servers they
	 * play on. Not quarantined ones, nor ones without a ready version.
	 */
	Rpc.make('ListSharedInstances', {
		success: Schema.Array(SharedInstanceSummary),
		error: Forbidden,
	}),
	Rpc.make('CreateSharedInstance', {
		payload: { name: Text() },
		success: Schema.Struct({ id: Schema.String }),
		error: Schema.Union([Forbidden, LimitReached]),
	}),
	/** Pending invitees may read it too, to preview the invite. */
	Rpc.make('GetSharedInstance', {
		payload: ShareId,
		success: SharedInstance,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	Rpc.make('UpdateSharedInstance', {
		payload: { ...ShareId, name: Text() },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Its files go once no version names them. */
	Rpc.make('DeleteSharedInstance', {
		payload: ShareId,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	/** Joined members only; players get the content, not who it is shared with. */
	Rpc.make('ListInstanceUsers', {
		payload: ShareId,
		success: InstanceUsers,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	/** Answers the ids it could not invite. */
	Rpc.make('InviteInstanceUsers', {
		payload: { ...ShareId, userIds: IdList },
		success: Schema.Struct({ failed: Schema.Array(Schema.String) }),
		error: Schema.Union([NotFound, Forbidden, LimitReached]),
	}),
	/**
	 * The owner removes anyone; a member may remove only themselves, which also leaves the
	 * servers they played it through.
	 */
	Rpc.make('RemoveInstanceUsers', {
		payload: { ...ShareId, userIds: IdList },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('ListInvites', {
		payload: ShareId,
		success: Schema.Array(InviteLink),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('CreateInvite', {
		payload: { ...ShareId, ...NewInviteLink.fields },
		success: Schema.Struct({ id: Schema.String }),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('AcceptPendingInvite', { payload: ShareId, error: Schema.Union([NotFound, Forbidden]) }),
	Rpc.make('DeclinePendingInvite', { payload: ShareId, error: NotFound }),
	Rpc.make('AcceptInvite', {
		payload: { ...ShareId, inviteId: Schema.String },
		error: Schema.Union([NotFound, Forbidden, InvalidInput, LimitReached]),
	}),
	Rpc.make('DeleteInvite', {
		payload: { ...ShareId, inviteId: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('GetLatestVersion', {
		payload: ShareId,
		success: InstanceVersion,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	Rpc.make('AddVersionFiles', {
		payload: { ...ShareId, ...VersionFiles.fields },
		error: Schema.Union([NotFound, Forbidden, InvalidInput, PushInFlight]),
	}),
	Rpc.make('CreateVersion', {
		payload: { ...ShareId, ...NewInstanceVersion.fields },
		success: CreatedVersion,
		error: Schema.Union([NotFound, Forbidden, InvalidInput, LimitReached, NoStorage, PushInFlight]),
	}),
	Rpc.make('GetVersion', {
		payload: ShareVersionId,
		success: InstanceVersion,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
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
	Rpc.make('SetIcon', {
		payload: { ...ShareId, image: IconImage },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	Rpc.make('SetGeneratedIcon', {
		payload: { ...ShareId, icon: IconConfig },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('RemoveIcon', { payload: ShareId, error: Schema.Union([NotFound, Forbidden]) }),
	Rpc.make('GetShareStorage', { success: ShareStorage }),
	Rpc.make('GetBlacklistStatus', {
		payload: { userId: Schema.String },
		success: Schema.Struct({ blacklisted: Schema.Boolean }),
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
	Rpc.make('ListPlayerLinks', {
		payload: ServerRef,
		success: Schema.Array(InviteLink),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('CreatePlayerLink', {
		payload: { ...ServerRef, ...FollowedShare.fields, ...NewInviteLink.fields },
		success: Schema.Struct({ id: Schema.String }),
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('DeletePlayerLink', {
		payload: { ...ServerRef, inviteId: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('ListFriends', { success: Schema.Array(UserFriend) }),
	/** The friends who are online and what they are playing. */
	Rpc.make('ListFriendStatuses', { success: Schema.Array(UserStatus) }),
	/** Sends a request to the user with this id or username, or accepts theirs. */
	Rpc.make('AddFriend', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden, Conflict]),
	}),
	/** Removes a friend, or declines or cancels a request. */
	Rpc.make('RemoveFriend', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('ListBlocks', { success: Schema.Array(Schema.String) }),
	Rpc.make('BlockUser', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Conflict]),
	}),
	Rpc.make('UnblockUser', { payload: { id: Schema.String }, error: NotFound }),
	/** The caller's own profile. */
	Rpc.make('EditUser', {
		payload: { id: Schema.String, ...UserUpdate.fields },
		error: Schema.Union([NotFound, Forbidden, UsernameTaken]),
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
	/** Only what the account chose, without the defaults `GetPreferences` fills in. */
	Rpc.make('GetChosenPreferences', {
		payload: { id: Schema.String },
		success: PreferencesUpdate,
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
	Rpc.make('ListUserNotifications', {
		payload: { id: Schema.String },
		success: Schema.Array(Notification),
		error: Forbidden,
	}),
	Rpc.make('GetNotification', {
		payload: { id: Schema.String },
		success: Notification,
		error: NotFound,
	}),
	Rpc.make('ReadNotification', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('DeleteNotification', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('GetNotifications', { payload: { ids: IdList }, success: Schema.Array(Notification) }),
	Rpc.make('ReadNotifications', { payload: { ids: IdList } }),
	Rpc.make('DeleteNotifications', { payload: { ids: IdList } }),
	Rpc.make('ListSessions', { success: Schema.Array(UserSession) }),
	Rpc.make('DeleteSession', { payload: { id: Schema.String }, error: NotFound }),
	Rpc.make('StartTwoFactorSetup', { success: TwoFactorSecret, error: Conflict }),
	Rpc.make('EnableTwoFactor', {
		payload: { code: Code, flow: Code },
		success: BackupCodes,
		error: Schema.Union([InvalidInput, InvalidCredentials, RateLimited]),
	}),
	Rpc.make('DisableTwoFactor', {
		payload: { code: Code },
		error: Schema.Union([InvalidInput, InvalidCredentials, RateLimited]),
	}),
	Rpc.make('ResendVerifyEmail', { error: Schema.Union([Conflict, Unavailable, RateLimited]) }),
	Rpc.make('ChangeEmail', {
		payload: { email: Schema.String.check(Schema.isBetweenLength(1, 254)) },
		error: Schema.Union([InvalidInput, Conflict, Unavailable]),
	}),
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
	/** Mails a reset link, to `email` when given. */
	Rpc.make('ForcePasswordReset', {
		payload: { id: Schema.String, email: Schema.optionalKey(Schema.String) },
		error: Schema.Union([NotFound, Forbidden, Unavailable, InvalidInput]),
	}),
	Rpc.make('ResetUserTwoFactor', {
		payload: { id: Schema.String },
		error: Schema.Union([NotFound, Forbidden]),
	}),
).middleware(AccountAuth)

/** Calls a paired Core makes with its key. A Core acts for its owner on shares of its servers. */
const CoreRpcs = RpcGroup.make(
	Rpc.make('ReportState', { payload: StateReport, error: InvalidInput }),
	/** Answers what to drop and what to pull. */
	Rpc.make('ReportStorage', { payload: StorageReport, success: StorageAnswer }),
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
	Rpc.make('RenameServerShare', {
		payload: { ...ShareId, name: Text() },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('DeleteServerShare', { payload: ShareId, error: Schema.Union([NotFound, Forbidden]) }),
	Rpc.make('SetServerShareIcon', {
		payload: { ...ShareId, image: IconImage },
		error: Schema.Union([NotFound, Forbidden, InvalidInput]),
	}),
	Rpc.make('SetServerShareGeneratedIcon', {
		payload: { ...ShareId, icon: IconConfig },
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('RemoveServerShareIcon', {
		payload: ShareId,
		error: Schema.Union([NotFound, Forbidden]),
	}),
	Rpc.make('AddServerShareVersionFiles', {
		payload: { ...ShareId, ...VersionFiles.fields },
		error: Schema.Union([NotFound, Forbidden, InvalidInput, PushInFlight]),
	}),
	Rpc.make('CreateServerShareVersion', {
		payload: { ...ShareId, ...NewInstanceVersion.fields },
		success: CreatedVersion,
		error: Schema.Union([NotFound, Forbidden, InvalidInput, LimitReached, NoStorage, PushInFlight]),
	}),
	Rpc.make('GetLatestShareVersion', {
		payload: ShareId,
		success: InstanceVersion,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
	Rpc.make('GetShareVersion', {
		payload: ShareVersionId,
		success: InstanceVersion,
		error: Schema.Union([NotFound, NotMember, Forbidden]),
	}),
).middleware(CoreAuth)

/** The dev runner's calls, on a local dev backend only. */
const DevRpcs = RpcGroup.make(
	/** Signs in a scenario account, making it on first use. Never a real account. */
	Rpc.make('Session', {
		payload: { username: Schema.String.check(Schema.isBetweenLength(1, 39)) },
		success: AuthSession,
		error: Schema.Union([InvalidInput, Forbidden]),
	}),
	/** The emails the backend would have sent, newest first. */
	Rpc.make('Outbox', { success: Schema.Array(OutboxEmail) }),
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

// The App holds the socket at `Paths.friends` open while signed in. Messages are JSON, one per
// frame, in these shapes.

/** An account's id. */
export const UserId = Schema.String
export type UserId = typeof UserId.Type

/** A relay socket between two friends' Apps, named by the App that opens it. */
const SocketId = Schema.String

/** What the backend sends the App. */
export const FriendsServerMessage = Schema.Union([
	/** A friend's presence changed. */
	Schema.TaggedStruct('StatusUpdate', { status: UserStatus }),
	Schema.TaggedStruct('UserOffline', { id: UserId }),
	/** Every online friend's presence, on connecting. */
	Schema.TaggedStruct('FriendStatuses', { statuses: Schema.Array(UserStatus) }),
	Schema.TaggedStruct('FriendRequest', { from: UserId }),
	Schema.TaggedStruct('FriendRequestRejected', { from: UserId }),
	/** This account's friends or blocks changed, by any of its installations. */
	Schema.TaggedStruct('FriendsChanged', {}),
	Schema.TaggedStruct('FriendSocketListening', { user: UserId, socket: SocketId }),
	Schema.TaggedStruct('FriendSocketStoppedListening', { user: UserId }),
	Schema.TaggedStruct('SocketConnected', { toSocket: SocketId, newSocket: SocketId }),
	Schema.TaggedStruct('SocketClosed', { socket: SocketId }),
	Schema.TaggedStruct('SocketData', { socket: SocketId, data: Schema.Uint8Array }),
	Schema.TaggedStruct('Notified', { notification: Notification }),
	/** A list of a share the account is in changed: a page showing it fetches it again. */
	Schema.TaggedStruct('SharedInstanceChanged', {
		sharedInstanceId: Schema.String,
		list: Schema.Literals(['users', 'versions']),
	}),
])
export type FriendsServerMessage = typeof FriendsServerMessage.Type

/** What the App sends the backend. */
export const FriendsClientMessage = Schema.Union([
	/** What the account plays now, or null. */
	Schema.TaggedStruct('StatusUpdate', { profileName: Schema.NullOr(Schema.String) }),
	Schema.TaggedStruct('SocketListen', { socket: SocketId }),
	Schema.TaggedStruct('SocketClose', { socket: SocketId }),
	Schema.TaggedStruct('SocketSend', { socket: SocketId, data: Schema.Uint8Array }),
])
export type FriendsClientMessage = typeof FriendsClientMessage.Type

/**
 * What stays plain HTTP: sockets the Durable Objects hold (with hibernation, which keeps idle
 * sockets free) and images an `<img>` loads. The ticket keys' static file is `TicketKeysApi`.
 */
export const Paths = {
	rpc: '/rpc',
	/** A Core waits here, with its key, until the owner approves its code: a `null` message. */
	waitForSignIn: '/core/auth/wait',
	/** A paired Core keeps this socket open: `Introduction`s in, `Introduced`s out. */
	linkCore: '/core/link',
	/** The App's friends socket, `?code=<session>`: `FriendsServerMessage`s in, `FriendsClientMessage`s out. */
	friends: '/_internal/launcher_socket',
} as const
