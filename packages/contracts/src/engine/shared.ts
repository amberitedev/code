/** What every part of the engine's contract shares: its errors, numbers and common shapes. */
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/** The caller sent something the engine refuses, such as a path outside the instance. */
export class InvalidInput extends Schema.TaggedError<InvalidInput>()('InvalidInput', {
	message: Schema.String,
}) {}

/** The caller may not do this: the host's access check refused it. */
export class Forbidden extends Schema.TaggedError<Forbidden>()('Forbidden', {
	message: Schema.String,
}) {}

/** No such instance, world, job or file. */
export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {
	message: Schema.String,
}) {}

/** What the call would change is not as it expected, such as a file already where it would write. */
export class Conflict extends Schema.TaggedError<Conflict>()('Conflict', {
	message: Schema.String,
}) {}

export const SharedInstanceUnavailableReason = Schema.Literals([
	'deleted',
	'accessRevoked',
	'quarantined',
])
export type SharedInstanceUnavailableReason = typeof SharedInstanceUnavailableReason.Type

/** The shared instance is gone for the caller: deleted, its access revoked, or quarantined. */
export class SharedInstanceUnavailable extends Schema.TaggedError<SharedInstanceUnavailable>()(
	'SharedInstanceUnavailable',
	{ reason: SharedInstanceUnavailableReason, message: Schema.String },
) {}

/** What went wrong, for a caller that shows each differently. */
export const EngineFailureKind = Schema.Literals([
	'network',
	'filesystem',
	'permissionDenied',
	'java',
	'archive',
	'parse',
	'path',
	'database',
	'metadata',
	'launcher',
	'hash',
	'notLoggedIn',
	'loginCanceled',
	'noMinecraftProfile',
	'noLoaderVersion',
	'modrinthApi',
	'sharingApi',
	'shareFileNotAllowed',
	'shareOwnerBehind',
	'shareLimitReached',
	'shareTooLarge',
	'noStorage',
	'pushInFlight',
	'pushUnconfirmed',
	'diskFull',
	'egressSpent',
	'filesBroken',
	'filesUnavailable',
	'internal',
])
export type EngineFailureKind = typeof EngineFailureKind.Type

/** The engine failed doing what was asked. `kind` says how, `message` says what. */
export class EngineFailure extends Schema.TaggedError<EngineFailure>()('EngineFailure', {
	kind: EngineFailureKind,
	message: Schema.String,
}) {}

/** The caller's session is unknown or has ended. Sign in again, then call again. */
export class SessionEnded extends Schema.TaggedError<SessionEnded>()('SessionEnded', {
	message: Schema.String,
}) {}

/**
 * A stream of changes fell behind and missed some, so it ended. Subscribe again, and read the
 * current state again too.
 */
export class Lagged extends Schema.TaggedError<Lagged>()('Lagged', {
	message: Schema.String,
}) {}

/** No instance by this id that the caller may use. */
export class InstanceNotFound extends Schema.TaggedError<InstanceNotFound>()('InstanceNotFound', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return `There is no instance ${this.instanceId}.`
	}
}

/**
 * Which kind of instance it is. An engine answers every instance call, sending each to the
 * implementation for the instance's kind.
 */
export const InstanceKind = Schema.TaggedUnion({ Client: {}, Server: {} })
export type InstanceKind = typeof InstanceKind.Type

/** The call is one the instance's kind does not do, such as a server asked to launch as a player. */
export class NotForThisKind extends Schema.TaggedError<NotForThisKind>()('NotForThisKind', {
	instanceId: Schema.String,
	kind: InstanceKind,
	/** The call's tag. */
	operation: Schema.String,
}) {
	override get message(): string {
		const kind = this.kind._tag === 'Client' ? 'a player instance' : 'a server'
		return `${this.operation} does not apply to ${kind}.`
	}
}

/** Every error an engine call fails with. */
export const EngineError = Schema.Union([
	InvalidInput,
	Forbidden,
	SessionEnded,
	NotFound,
	Conflict,
	SharedInstanceUnavailable,
	Lagged,
	EngineFailure,
])
export type EngineError = typeof EngineError.Type

/**
 * Marks an RPC a Core answers over the network: one on a server's content, files and logs. The
 * rest reach the machine itself, such as launch hooks, Java or the store, and a Core answers them
 * only on its own socket. A new RPC is local-only until it is marked.
 */
export const Remote = Context.Reference<boolean>('amberite/engine/Remote', {
	defaultValue: () => false,
})

declare module 'effect/Schema' {
	namespace Annotations {
		interface Annotations {
			/** See {@link hostPath}. */
			readonly hostPath?: 'local' | 'omittedRemotely' | undefined
		}
	}
}

/**
 * A path on the engine's own computer, which means nothing to another device and says too much
 * about this one. No `Remote` RPC carries one (`remote.test.ts`) unless it is `omittedRemotely`:
 * a Core leaves it out before answering.
 */
export const hostPath = (reach: 'local' | 'omittedRemotely' = 'local') =>
	Schema.String.annotate({ hostPath: reach })

/**
 * Numbers, each with exactly the range of the Rust integer `import!` maps it to. Kept in an
 * object, not exported one by one: an exported schema becomes a Rust type of its own.
 */
export const Num = {
	u16: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
	u32: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_294_967_295 })),
	i32: Schema.Int.check(Schema.isBetween({ minimum: -2_147_483_648, maximum: 2_147_483_647 })),
	/** A count or a size in bytes. */
	u64: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	/** Such as Unix seconds. */
	i64: Schema.Int,
}

/** A key the caller may leave out, which reads as null. */
export const Nullable = <S extends Schema.Top>(schema: S) =>
	Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

export const ModLoader = Schema.Literals([
	'vanilla',
	'forge',
	'fabric',
	'quilt',
	'neoforge',
	'paper',
])
export type ModLoader = typeof ModLoader.Type

export const ReleaseChannel = Schema.Literals(['release', 'beta', 'alpha'])
export type ReleaseChannel = typeof ReleaseChannel.Type

export const ProjectType = Schema.Literals([
	'mod',
	'datapack',
	'resourcepack',
	'shaderpack',
	'plugin',
])
export type ProjectType = typeof ProjectType.Type
