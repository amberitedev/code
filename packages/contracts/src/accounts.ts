/**
 * Who is signed in on this computer: the Amberite accounts the App keeps sessions for, and the
 * Minecraft accounts it plays as. The desktop host keeps both, so they outlive the window and a
 * launch can use them.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

/** The person closed Microsoft's sign-in window. */
export class SignInCanceled extends Schema.TaggedError<SignInCanceled>()('SignInCanceled', {}) {}

/** No saved account has this id. */
export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()('AccountNotFound', {
	id: Schema.String,
}) {}

/** The account the page calls the backend as: its session token, and whose it is. */
export const SignedIn = Schema.Struct({ userId: Schema.String, token: Schema.String })
export type SignedIn = typeof SignedIn.Type

/** The saved accounts, in the order they were added, and the one signed in, if any. */
export const Accounts = Schema.Struct({
	signedIn: Schema.NullOr(SignedIn),
	/** Every saved account's id, the signed-in one too. A signed-out one stays until removed. */
	saved: Schema.Array(Schema.String),
})
export type Accounts = typeof Accounts.Type

/** Why Amberite did not sign the account in. The UI words each one. */
export const SignInFailure = Schema.Literals(['unreachable', 'refused', 'locked', 'unknown'])
export type SignInFailure = typeof SignInFailure.Type

/** The Amberite half of a sign-in failed. `detail` is what went wrong, for a support request. */
export class SignInFailed extends Schema.TaggedError<SignInFailed>()('SignInFailed', {
	reason: SignInFailure,
	detail: Schema.String,
}) {}

/** Why Microsoft, Xbox or Minecraft refused a sign-in. The UI words each one. */
export const MinecraftSignInFailure = Schema.Literals([
	'tokenExpired',
	'clockOutOfSync',
	'rateLimited',
	'serviceUnavailable',
	'connectionRefused',
	'network',
	'ageVerification',
	'banned',
	'restricted',
	'noXboxProfile',
	'termsNotAccepted',
	'regionUnavailable',
	'adultVerification',
	'underage',
	'xstsRejected',
	'noMinecraftProfile',
	'windowFailed',
	'unknown',
])
export type MinecraftSignInFailure = typeof MinecraftSignInFailure.Type

/** A Minecraft sign-in step failed. `detail` is what went wrong, for a support request. */
export class MinecraftSignInFailed extends Schema.TaggedError<MinecraftSignInFailed>()(
	'MinecraftSignInFailed',
	{ reason: MinecraftSignInFailure, detail: Schema.String },
) {}

/** Mojang's session server, which every launch needs, could not be reached. */
export class MinecraftUnreachable extends Schema.TaggedError<MinecraftUnreachable>()(
	'MinecraftUnreachable',
	{ detail: Schema.String },
) {}

/** A Minecraft account the App can launch as. */
export const MinecraftAccount = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	name: Schema.String,
	/** The one launches use. */
	active: Schema.Boolean,
})
export type MinecraftAccount = typeof MinecraftAccount.Type

/** A Minecraft account that could not be linked. */
export const NotLinked = Schema.Struct({
	id: Schema.String.check(Schema.isUUID()),
	/** Null when it is linked to someone else's Amberite account. */
	reason: Schema.NullOr(MinecraftSignInFailure),
})
export type NotLinked = typeof NotLinked.Type

/** The Amberite account has no room for them. */
export class TooManyMinecraftAccounts extends Schema.TaggedError<TooManyMinecraftAccounts>()(
	'TooManyMinecraftAccounts',
	{ limit: Schema.Int },
) {}

/** A finished sign-in with Minecraft. */
export const MinecraftSignIn = Schema.Struct({
	minecraftId: Schema.String.check(Schema.isUUID()),
	/**
	 * It made a new Amberite account, and the launcher has other Minecraft accounts that may be
	 * theirs too.
	 */
	askAboutOthers: Schema.Boolean,
})
export type MinecraftSignIn = typeof MinecraftSignIn.Type

export const AccountRpcs = RpcGroup.make(
	/** The saved Amberite accounts and who is signed in, now and after each change. */
	Rpc.make('WatchAccounts', { success: Accounts, stream: true }),
	/**
	 * Signs in to Amberite with a Minecraft account of the launcher, or, for null, with the one
	 * Microsoft's sign-in window signs in to, which is added to the launcher too.
	 */
	Rpc.make('SignIn', {
		payload: { minecraftId: Schema.NullOr(Schema.String.check(Schema.isUUID())) },
		success: MinecraftSignIn,
		error: Schema.Union([SignInCanceled, MinecraftSignInFailed, SignInFailed, AccountNotFound]),
	}),
	/**
	 * Links Minecraft accounts of the launcher to the signed-in Amberite account. Answers those it
	 * could not link; the others are linked.
	 */
	Rpc.make('LinkMinecraftAccounts', {
		payload: { ids: Schema.Array(Schema.String.check(Schema.isUUID())) },
		success: Schema.Array(NotLinked),
		error: Schema.Union([SignInFailed, TooManyMinecraftAccounts]),
	}),
	/** Signs out, keeping every account saved. */
	Rpc.make('SignOut', {}),
	Rpc.make('SwitchAccount', { payload: { userId: Schema.String }, error: AccountNotFound }),
	/** Forgets an account and ends its session. Removing the signed-in one signs out. */
	Rpc.make('RemoveAccount', { payload: { userId: Schema.String } }),

	/** The Minecraft accounts, now and after each change. */
	Rpc.make('WatchMinecraftAccounts', { success: Schema.Array(MinecraftAccount), stream: true }),
	/**
	 * Opens Microsoft's sign-in window and adds the account it signs in to, which becomes the
	 * active one. Closing the window cancels. When this computer has no Amberite account saved, it
	 * signs in to the Minecraft account's too, if it can.
	 */
	Rpc.make('SignInToMinecraft', {
		success: MinecraftSignIn,
		error: Schema.Union([SignInCanceled, MinecraftSignInFailed]),
	}),
	Rpc.make('SetActiveMinecraftAccount', {
		payload: { id: Schema.String.check(Schema.isUUID()) },
		error: AccountNotFound,
	}),
	/** Removing the active account makes the next one active. */
	Rpc.make('RemoveMinecraftAccount', { payload: { id: Schema.String.check(Schema.isUUID()) } }),
	/** Fails when Mojang's session server cannot be reached. */
	Rpc.make('CheckMinecraftReachable', { error: MinecraftUnreachable }),
)
