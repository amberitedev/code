/**
 * Who is signed in on this computer: the Amberite accounts the App keeps sessions for, and the
 * Minecraft accounts it plays as. The desktop host keeps both, so they outlive the window and a
 * launch can use them.
 */
import * as Schema from 'effect/Schema'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'
import { Rpc, RpcGroup } from 'effect/rpc'

/** The person closed the sign-in window or page, or cancelled the wait. */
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

export const SignInFlow = Schema.Literals(['signIn', 'signUp'])
export type SignInFlow = typeof SignInFlow.Type

/** Why a Modrinth sign-in failed. The UI words each one. */
export const SignInFailure = Schema.Literals(['unreachable', 'badReply', 'browser', 'unknown'])
export type SignInFailure = typeof SignInFailure.Type

/** A Modrinth sign-in failed. `detail` is what went wrong, for a support request. */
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

export const AccountRpcs = RpcGroup.make(
	/** The saved Amberite accounts and who is signed in, now and after each change. */
	Rpc.make('WatchAccounts', { success: Accounts, stream: true }),
	/**
	 * Opens the sign-in page in the browser and waits for it to hand back a session, which then
	 * becomes the signed-in account. `addAccount` keeps the page from reusing a browser session.
	 */
	Rpc.make('SignIn', {
		payload: { flow: SignInFlow, addAccount: Schema.Boolean },
		error: Schema.Union([SignInCanceled, SignInFailed]),
	}),
	/** Ends a `SignIn` that is waiting, which then fails with `SignInCanceled`. */
	Rpc.make('CancelSignIn', {}),
	/** Signs out, keeping every account saved. */
	Rpc.make('SignOut', {}),
	Rpc.make('SwitchAccount', { payload: { userId: Schema.String }, error: AccountNotFound }),
	/** Forgets an account and ends its session. Removing the signed-in one signs out. */
	Rpc.make('RemoveAccount', { payload: { userId: Schema.String } }),

	/** The Minecraft accounts, now and after each change. */
	Rpc.make('WatchMinecraftAccounts', { success: Schema.Array(MinecraftAccount), stream: true }),
	/**
	 * Opens Microsoft's sign-in window and adds the account it signs in to, which becomes the
	 * active one. Closing the window cancels.
	 */
	Rpc.make('SignInToMinecraft', {
		success: MinecraftAccount,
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

/**
 * The page the browser lands on after a Modrinth sign-in, served on a loopback port for the
 * sign-in's length (RFC 8252). It answers a page saying whether the sign-in went through.
 */
export class SignInReplyApi extends HttpApi.make('signInReply').add(
	HttpApiGroup.make('signInReply', { topLevel: true }).add(
		HttpApiEndpoint.get('reply', '/', {
			query: { code: Schema.optionalKey(Schema.String), nonce: Schema.optionalKey(Schema.String) },
			success: Schema.String.pipe(
				HttpApiSchema.asText({ contentType: 'text/html; charset=utf-8' }),
			),
		}),
	),
) {}
