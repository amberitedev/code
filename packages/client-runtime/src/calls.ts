import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { RpcClientError } from 'effect/rpc'

/** Who answers a client's calls: the App's own Rust, one of the account's Cores, or our backend. */
const Callee = Schema.Literals(['app', 'core', 'backend'])
type Callee = typeof Callee.Type

const UNREACHED: Record<Callee, string> = {
	app: 'The App stopped answering. Restart it, then try again.',
	core: "Can't reach your Core. Check that it is running and that you're online, then try again.",
	backend: 'Could not reach Amberite. Check your connection and try again.',
}

const BROKE: Record<Callee, string> = {
	app: 'The App ran into a problem. Try again in a moment.',
	core: 'Your Core ran into a problem. Try again in a moment.',
	backend: 'Amberite ran into a problem. Try again in a moment.',
}

/**
 * A call that failed with no error its RPC declares, and why, as a sentence for the user. It is an
 * `RpcClientError`, so what handles one of those handles this.
 */
export class CallFailed extends RpcClientError.RpcClientError.extend<CallFailed>('CallFailed')({
	callee: Callee,
	/** False when the callee answered, but refused or broke. */
	unreached: Schema.Boolean,
	sentence: Schema.String,
}) {
	override get message(): string {
		return this.sentence
	}

	static unreached(callee: Callee, reason: RpcClientError.RpcClientError['reason']) {
		return new CallFailed({ callee, unreached: true, sentence: UNREACHED[callee], reason })
	}
}

/** What a Core or the backend says no with while a Core is opened, so both were reached. */
const SAID_NO = new Set([
	'AccountChanged',
	'AccountLocked',
	'CoreNotOnAccount',
	'InvalidCredentials',
	'SignInRefused',
	'TooManySignIns',
])

const isUnanswered = Schema.is(RpcClientError.RpcClientError)
export const isCallFailed = Schema.is(CallFailed)

const unanswered = (callee: Callee, { reason }: RpcClientError.RpcClientError) => {
	if (callee === 'backend' && !(reason._tag === 'HttpError' && reason.kind === 'TransportError'))
		return new CallFailed({ callee, unreached: false, sentence: BROKE[callee], reason })
	if (callee === 'core' && reason._tag === 'SocketOpenError') {
		const { cause } = reason
		// Opening a Core's socket can ask the backend, which may be what was not reached.
		if (isCallFailed(cause) && cause.callee === 'backend') return cause
		if (cause instanceof Error && '_tag' in cause && SAID_NO.has(String(cause._tag)))
			return new CallFailed({ callee, unreached: false, sentence: cause.message, reason })
	}
	return CallFailed.unreached(callee, reason)
}

/** Our Rust says why it refused in the defect. The backend's defects are bugs, in its own words. */
const refused = (callee: Callee, defect: unknown) => {
	const said = defect instanceof Error ? defect.message : defect
	const sentence =
		callee !== 'backend' && typeof said === 'string' && said !== '' ? said : BROKE[callee]
	return new CallFailed({
		callee,
		unreached: false,
		sentence,
		reason: new RpcClientError.RpcClientDefect({ message: sentence, cause: defect }),
	})
}

/**
 * What a feed is at now, or nothing when it ends first. A refusal our own Rust does not declare is
 * a defect in its feeds; nothing starts this one again, so here it fails with a `CallFailed`.
 */
export const current = <A, E, R>(feed: Stream.Stream<A, E, R>) =>
	Stream.runHead(feed).pipe(Effect.catchDefect((defect) => Effect.fail(refused('app', defect))))

const isCall = (value: unknown): value is (...args: ReadonlyArray<unknown>) => unknown =>
	typeof value === 'function'

/**
 * `client`, whose calls answer what `wrap` makes of them. `again` makes the same call on another
 * client.
 */
export const wrapCalls = <C extends object>(
	client: C,
	wrap: (result: unknown, again: (other: C) => unknown) => unknown,
): C =>
	new Proxy(client, {
		get: (target, key) => {
			const method: unknown = Reflect.get(target, key)
			if (!isCall(method)) return method
			return (...args: ReadonlyArray<unknown>) =>
				wrap(method(...args), (other) => {
					const call: unknown = Reflect.get(other, key)
					return isCall(call) ? call(...args) : undefined
				})
		},
	})

/**
 * `client`, whose calls fail with a `CallFailed` when `callee` is not reached, or refuses for a
 * reason its RPC does not declare, which would otherwise be a defect and take the page with it.
 */
export const explaining = <C extends object>(callee: Callee, client: C): C => {
	const explain = (cause: Cause.Cause<unknown>, defects: boolean): Cause.Cause<unknown> => {
		const error = Option.getOrUndefined(Cause.findErrorOption(cause))
		if (isUnanswered(error)) return Cause.fail(unanswered(callee, error))
		const died = cause.reasons.find(Cause.isDieReason)
		return defects && error === undefined && died !== undefined
			? Cause.fail(refused(callee, died.defect))
			: cause
	}
	return wrapCalls(client, (result) => {
		if (Stream.isStream(result))
			return Stream.catchCause(result, (cause) =>
				// Our own feeds start again for as long as they fail, so there a defect has to stay one.
				Stream.failCause(explain(cause, callee !== 'app')),
			)
		if (Effect.isEffect(result))
			// @effect-diagnostics-next-line anyUnknownInErrorContext:off -- any call of the client, whose types the proxy cannot name
			return Effect.catchCause(result, (cause) => Effect.failCause(explain(cause, true)))
		return result
	})
}
