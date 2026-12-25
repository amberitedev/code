/**
 * Who may use a Core: its health, signing in with a ticket from the backend, the devices signed
 * in, pairing, and the log of what happened on it.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { NotFound, Nullable, Num, Remote } from '../engine/shared'
import { dangerous, owner } from './shared'

/**
 * Bumped only when old and new sides can no longer talk to each other. Releases do not touch it.
 * `shared::PROTOCOL_VERSION` is the Rust copy, which its test holds to this one.
 */
export const PROTOCOL_VERSION = 2

/** Whether the Core is up, which Core it is, and the protocol it speaks. Anyone may ask. */
export const Health = Schema.Struct({
	/** The `PROTOCOL_VERSION` the Core speaks. */
	protocol: Num.u32,
	version: Schema.String,
	coreId: Schema.String,
})
export type Health = typeof Health.Type

export const CoreUser = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatarUrl: Schema.NullOr(Schema.String),
})
export type CoreUser = typeof CoreUser.Type

/** A device signed in to the Core. */
export const CoreSession = Schema.Struct({
	/** For listing and revoking. Not the token. */
	id: Schema.String,
	user: CoreUser,
	deviceName: Schema.String,
	createdAt: Schema.DateTimeUtc,
	/** Written at most once an hour. */
	lastUsedAt: Schema.DateTimeUtc,
	/** It ends then unless it is used before; it never lasts past a year from `createdAt`. */
	expiresAt: Schema.DateTimeUtc,
	/** The session making this call. */
	current: Schema.Boolean,
})
export type CoreSession = typeof CoreSession.Type

export const SignedIn = Schema.Struct({
	/**
	 * 256 random bits, sent as the bearer. The Core stores only its hash, and the App keeps it in
	 * the OS keychain, out of the webview.
	 */
	token: Schema.String,
	session: CoreSession,
})
export type SignedIn = typeof SignedIn.Type

export const TicketProblem = Schema.Literals([
	'invalid',
	'reused',
	'wrongCore',
	'expired',
	/** The Core's clock is too far from the backend's to trust any ticket. */
	'clockWrong',
])
export type TicketProblem = typeof TicketProblem.Type

/** The Core would not take the ticket. Get a new one and sign in again. */
export class SignInRefused extends Schema.TaggedError<SignInRefused>()('SignInRefused', {
	problem: TicketProblem,
}) {
	override get message(): string {
		return this.problem === 'clockWrong'
			? "The Core's clock is wrong, so it cannot check sign-ins."
			: 'The Core would not take the sign-in ticket. Try again.'
	}
}

/** More than ten sign-ins from one address in a minute. */
export class TooManySignIns extends Schema.TaggedError<TooManySignIns>()('TooManySignIns', {}) {
	override get message(): string {
		return 'Too many sign-ins. Wait a minute and try again.'
	}
}

export const SortOrder = Schema.Literals(['asc', 'desc'])
export type SortOrder = typeof SortOrder.Type

/** Who or what caused an entry of the activity log. */
export const ActionUser = Schema.TaggedUnion({
	User: { userId: Schema.String },
	/** The `copal` CLI on the Core's own machine. */
	Cli: {},
	Schedule: {},
	CrashRestart: {},
	Core: {},
})
export type ActionUser = typeof ActionUser.Type

export const CrashCause = Schema.Literals(['outOfMemory', 'killed', 'didNotStart'])
export type CrashCause = typeof CrashCause.Type

/** What happened, by tag. A filter names these tags. */
export const Action = Schema.TaggedUnion({
	SignedIn: { sessionId: Schema.String, deviceName: Schema.String },
	SessionRevoked: { sessionId: Schema.String },
	ServerCreated: {},
	ServerDeleted: {},
	ServerStarted: {},
	ServerStopped: {},
	ServerRestarted: {},
	ServerKilled: {},
	ConsoleCommandExecuted: { command: Schema.String },
	SettingsChanged: {},
	ContentChanged: {},
	WhitelistTurnedOn: {},
	WhitelistTurnedOff: {},
	PlayerAllowed: { name: Schema.String },
	PlayerDisallowed: { name: Schema.String },
	PlayerBanned: { name: Schema.String },
	PlayerUnbanned: { name: Schema.String },
	OperatorAdded: { name: Schema.String },
	OperatorRemoved: { name: Schema.String },
	BackupCreated: { id: Schema.String },
	BackupRestored: { id: Schema.String },
	BackupDeleted: { id: Schema.String },
	BackupRenamed: { id: Schema.String },
	BackupDownloaded: { id: Schema.String },
	WorldDownloaded: {},
	EulaAccepted: {},
	CoreUpdated: { version: Schema.String },
	CoreRolledBack: { version: Schema.String },
	CorePaired: {},
	CoreRemoved: {},
	CoreStarted: { version: Schema.String },
	ServerCrashed: {
		exitCode: Schema.NullOr(Num.i32),
		/** Null when the Core cannot tell. */
		cause: Schema.NullOr(CrashCause),
		/** The memory the server had. Null when the server is gone. */
		memoryMb: Schema.NullOr(Num.u32),
	},
	ServerFrozen: {},
	PlayerJoined: { name: Schema.String },
	PlayerLeft: { name: Schema.String },
	BackupFailed: { id: Schema.String, error: Schema.String },
	ConnectionLost: { problem: Schema.String },
	ConnectionRestored: {},
})
export type Action = typeof Action.Type

export const EventLevel = Schema.Literals(['info', 'warning', 'problem'])
export type EventLevel = typeof EventLevel.Type

export const ActionEntry = Schema.Struct({
	/** Larger for later entries. */
	id: Num.i64,
	actor: ActionUser,
	action: Action,
	level: EventLevel,
	/** Null for what happened to the Core itself. */
	serverId: Schema.NullOr(Schema.String),
	at: Schema.DateTimeUtc,
})
export type ActionEntry = typeof ActionEntry.Type

export const ActivityUser = Schema.Struct({
	username: Schema.String,
	avatarUrl: Schema.NullOr(Schema.String),
})
export type ActivityUser = typeof ActivityUser.Type

/** One page of what people did. */
export const ActivityPage = Schema.Struct({
	entries: Schema.Array(ActionEntry),
	/** Pass as `offset` for the next page. Null on the last page. */
	nextOffset: Schema.NullOr(Num.u32),
	/** Every user `entries` names, by id. */
	users: Schema.Record(Schema.String, ActivityUser),
})
export type ActivityPage = typeof ActivityPage.Type

/** One page of everything that happened on the Core, whoever caused it. */
export const EventLogPage = Schema.Struct({
	/** By time, in the order asked. */
	entries: Schema.Array(ActionEntry),
	/** Pass as `cursor` for the next page. Null on the last page. */
	next: Schema.NullOr(Num.i64),
	/** Every user `entries` names, by id. */
	users: Schema.Record(Schema.String, ActivityUser),
})
export type EventLogPage = typeof EventLogPage.Type

export const PairingStatus = Schema.Struct({
	paired: Schema.Boolean,
	/** The owner's name while paired. */
	owner: Schema.NullOr(Schema.String),
	/** The code to enter in the App, like `MZUX-D576`. Null once paired, and while it is fetched. */
	code: Schema.NullOr(Schema.String),
	expiresAt: Schema.NullOr(Schema.DateTimeUtc),
})
export type PairingStatus = typeof PairingStatus.Type

export const PairingUnavailableReason = Schema.Literals(['paired', 'tooSoon'])
export type PairingUnavailableReason = typeof PairingUnavailableReason.Type

/** Pairing changes only while the Core is unpaired, or by the owner removing it. */
export class PairingUnavailable extends Schema.TaggedError<PairingUnavailable>()(
	'PairingUnavailable',
	{ reason: PairingUnavailableReason },
) {
	override get message(): string {
		return this.reason === 'paired'
			? 'This Core is already paired.'
			: 'A new code can be asked for once every 20 seconds.'
	}
}

export const CoreAccessRpcs = RpcGroup.make(
	/** Anyone may ask, before signing in. */
	Rpc.make('CheckHealth', { success: Health }),
	/** Trades a ticket the backend issued for this Core for a session on this device. */
	Rpc.make('SignIn', {
		payload: {
			ticket: Schema.String,
			/** Up to 64 characters. */
			deviceName: Schema.String,
		},
		success: SignedIn,
		error: Schema.Union([SignInRefused, TooManySignIns]),
	}),
	/** Every signed-in device. */
	Rpc.make('ListSessions', {
		success: Schema.Array(CoreSession),
		error: Schema.Union(owner),
	}),
	/** Ends this device's session. */
	Rpc.make('SignOut', { error: Schema.Union(owner) }),
	/** Ends another device's session. */
	Rpc.make('RevokeSession', {
		payload: { sessionId: Schema.String },
		error: Schema.Union([...dangerous, NotFound]),
	}),
	/** What people and the CLI did, newest first unless `order` says otherwise. */
	Rpc.make('ListActivity', {
		payload: {
			serverId: Nullable(Schema.String),
			/** Only these users' entries. */
			users: Nullable(Schema.Array(Schema.String)),
			/** Only these `Action` tags. */
			actions: Nullable(Schema.Array(Schema.String)),
			/** At most 100. 50 when left out. */
			limit: Nullable(Num.u32),
			offset: Nullable(Num.u32),
			order: Nullable(SortOrder),
			from: Nullable(Schema.DateTimeUtc),
			to: Nullable(Schema.DateTimeUtc),
		},
		success: ActivityPage,
		error: Schema.Union(owner),
	}),
	/** Everything that happened in the last 90 days, whoever caused it. */
	Rpc.make('ListEventLog', {
		payload: {
			from: Nullable(Schema.DateTimeUtc),
			to: Nullable(Schema.DateTimeUtc),
			serverId: Nullable(Schema.String),
			problemsOnly: Nullable(Schema.Boolean),
			/** At most 1000. 100 when left out. */
			limit: Nullable(Num.u32),
			/** Newest first when left out. */
			order: Nullable(SortOrder),
			/** The previous page's `next`. */
			cursor: Nullable(Num.i64),
			/**
			 * Only entries written after the one with this id, in the order they were written, for
			 * following the log. `order` and `cursor` are ignored.
			 */
			after: Nullable(Num.i64),
		},
		success: EventLogPage,
		error: Schema.Union(owner),
	}),
	/** Whether the Core is paired, and the code it shows while it is not. */
	Rpc.make('GetPairing', { success: PairingStatus, error: Schema.Union(owner) }),
	/** Drops the code shown for another, at most every 20 seconds, while unpaired. */
	Rpc.make('RequestPairingCode', {
		success: PairingStatus,
		error: Schema.Union([...owner, PairingUnavailable]),
	}),
	/** The owner removes the Core from their account: every session ends and a new code shows. */
	Rpc.make('Unpair', { error: Schema.Union(dangerous) }),
).annotateRpcs(Remote, true)
