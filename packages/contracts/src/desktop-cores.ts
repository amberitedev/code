/**
 * The App's way to a paired Core: its Rust dials the Core over Connect, signs in with a ticket
 * and keeps the session, then passes `CoreRpcs` through the `core/<id>` socket as that session.
 * A Core on another network answers only devices the backend introduced, which the webview asks.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { SignInRefused, TooManySignIns } from './core/access'
import { CoreSession } from './core/access'
import { FileFailed, InvalidPack, NoRoomForPack, RangeNotSatisfiable } from './core/files'
import { ServerBusy, ServerNotFound } from './core/shared'
import { Forbidden, hostPath, NotFound, Nullable, SessionEnded } from './engine/shared'

/** How a Core is reached. */
export const Reached = Schema.Literals([
	/** On this computer or its network. */
	'local',
	/** Across the internet, through both sides' routers. */
	'internet',
])
export type Reached = typeof Reached.Type

/** This device, for the backend to introduce to a Core on another network. */
export const CoreDialer = Schema.Struct({
	id: Schema.String,
	candidates: Schema.Array(Schema.String),
})
export type CoreDialer = typeof CoreDialer.Type

export const CoreRoute = Schema.Struct({
	/** Null while the Core is not reached. */
	reached: Schema.NullOr(Reached),
	/** Set when the Core was not reached and no introduction was given: introduce this. */
	dialer: Schema.NullOr(CoreDialer),
})
export type CoreRoute = typeof CoreRoute.Type

/** A paired Core as one account reaches it. */
const target = {
	coreId: Schema.String,
	/** The account signed in. A Core session belongs to one account and one Core. */
	account: Schema.String,
}

/** The App has no connection to the Core right now, so nothing was sent. */
export class CoreOffline extends Schema.TaggedError<CoreOffline>()('CoreOffline', {
	coreId: Schema.String,
}) {
	override get message(): string {
		return 'This Core is not connected right now.'
	}
}

/** The Core may have had the call, but its answer never came. */
export class CoreUnanswered extends Schema.TaggedError<CoreUnanswered>()('CoreUnanswered', {
	coreId: Schema.String,
	detail: Schema.String,
}) {
	override get message(): string {
		return `The Core did not answer: ${this.detail}`
	}
}

/** The account changed while signing in, so the session was ended and not kept. */
export class AccountChanged extends Schema.TaggedError<AccountChanged>()('AccountChanged', {}) {
	override get message(): string {
		return 'The account changed while signing in. Try again.'
	}
}

/** This device holds no session on the Core for the account. Sign in to it first. */
export class NotSignedInToCore extends Schema.TaggedError<NotSignedInToCore>()(
	'NotSignedInToCore',
	{ coreId: Schema.String },
) {
	override get message(): string {
		return 'Sign in to this Core first.'
	}
}

/** A file on a Core's server, to save on this computer. */
export const CoreFile = Schema.TaggedUnion({
	Backup: { serverId: Schema.String, backupId: Schema.String },
	World: { serverId: Schema.String },
	Modpack: { serverId: Schema.String },
})
export type CoreFile = typeof CoreFile.Type

const reach = [CoreOffline, CoreUnanswered, NotSignedInToCore, SessionEnded, Forbidden] as const

export const DesktopCoreRpcs = RpcGroup.make(
	/**
	 * Connects to the Core that holds the certificate with `fingerprint`, unless a connection is
	 * open. A Core not on this computer's network is not reached until the backend introduced this
	 * device: the answer carries the `dialer` to introduce, and the call is made again with where
	 * the backend says the Core is.
	 */
	Rpc.make('ConnectCore', {
		payload: {
			...target,
			/** The SHA-256 of the Core's certificate. */
			fingerprint: Schema.String,
			/** Where the Core is on its own network, `https://ip:port`. */
			address: Schema.String,
			/** Where the backend's introduction says the Core is. */
			introduced: Nullable(Schema.Array(Schema.String)),
		},
		success: CoreRoute,
		error: CoreUnanswered,
	}),
	/**
	 * Trades a ticket for a session on a connected Core, named after this computer, and keeps it
	 * for `account`. Answers the session, never its token.
	 */
	Rpc.make('SignInToCore', {
		payload: { ...target, fingerprint: Schema.String, ticket: Schema.String },
		success: CoreSession,
		error: Schema.Union([
			CoreOffline,
			CoreUnanswered,
			SignInRefused,
			TooManySignIns,
			AccountChanged,
		]),
	}),
	/** Ends `account`'s session on the Core when it answers, and forgets it either way. */
	Rpc.make('SignOutOfCore', { payload: target }),
	/** Whether `account` holds a session for the Core. It may have ended there. */
	Rpc.make('CheckCoreSession', { payload: target, success: Schema.Boolean }),
	/** Saves a file of a Core's server at `path` on this computer. Answers once it is written. */
	Rpc.make('DownloadCoreFile', {
		payload: { coreId: Schema.String, file: CoreFile, path: hostPath() },
		error: Schema.Union([...reach, ServerNotFound, NotFound, RangeNotSatisfiable, FileFailed]),
	}),
	/** Installs the `.mrpack` at `path` on a Core's stopped server. Answers once its install started. */
	Rpc.make('UploadModpackToCore', {
		payload: { coreId: Schema.String, serverId: Schema.String, path: hostPath() },
		error: Schema.Union([
			...reach,
			ServerNotFound,
			ServerBusy,
			NoRoomForPack,
			InvalidPack,
			FileFailed,
		]),
	}),
)
