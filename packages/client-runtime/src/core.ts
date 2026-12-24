import type { ListedCore } from '@amberite/contracts/backend'
import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Equal from 'effect/Equal'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Predicate from 'effect/Predicate'
import * as RcMap from 'effect/RcMap'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schedule from 'effect/Schedule'
import type * as Scope from 'effect/Scope'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'
import { Socket } from 'effect/socket'

import { Backend } from './backend.ts'
import { Desktop } from './desktop.ts'
import { Session } from './session.ts'

/**
 * Opens a byte socket to a Core as `account`'s session there. The desktop host provides it
 * through the `connect` tunnel its Rust opens. Each read of the socket opens a fresh stream, so the
 * RPC client reconnects when one drops.
 */
export class HostCoreSocket extends Context.Service<
	HostCoreSocket,
	(target: { readonly coreId: string; readonly account: string }) => Effect.Effect<Socket.Socket>
>()('@amberite/client-runtime/core/HostCoreSocket') {}

/**
 * Opens a byte socket to the Core `coreId`, signed in. `ended` forgets this device's session at a
 * Core that said it ended, so the next open signs in again.
 */
export class CoreSocket extends Context.Service<
	CoreSocket,
	{
		readonly open: (coreId: string) => Effect.Effect<Socket.Socket>
		readonly ended: (coreId: string) => Effect.Effect<void>
	}
>()('@amberite/client-runtime/core/CoreSocket') {}

/** The Core is not on the signed-in account, so opening it can never succeed until it is added. */
export class CoreNotOnAccount extends Schema.TaggedError<CoreNotOnAccount>()('CoreNotOnAccount', {
	coreId: Schema.String,
}) {
	override get message() {
		return 'This Core is not on your account.'
	}
}

/** How long a Core that did not answer the backend's introduction is only looked for from here. */
const UNANSWERED_FOR = Duration.toMillis('5 minutes')

const openFailed = (cause: Cause.Cause<unknown>) =>
	new Socket.SocketError({
		reason: new Socket.SocketOpenError({ kind: 'Unknown', cause: Cause.squash(cause) }),
	})

/**
 * The desktop's `CoreSocket`. Opening it costs no call to the backend for a Core on this network
 * with a session, and one for any other, which introduces this device and brings a ticket. A Core
 * that did not answer an introduction gets the next once it is back at the backend, which changes
 * its `lastSeen`, or after {@link UNANSWERED_FOR}.
 */
export const connectingCoreSocket = Layer.effect(
	CoreSocket,
	Effect.gen(function* () {
		const host = yield* HostCoreSocket
		const desktop = yield* Desktop
		const backend = yield* Backend
		const { signedIn } = yield* Session
		const unanswered = new Map<string, { readonly core: ListedCore; readonly until: number }>()
		const connect = Effect.fn('CoreSocket.connect')(function* (coreId: string, account: string) {
			const cores = yield* desktop.WatchAccount().pipe(
				Stream.map((state) => (state._tag === 'Known' ? state.cores : null)),
				Stream.runHead,
			)
			if (Option.isNone(cores) || cores.value === null)
				return yield* Effect.die(new Error('Amberite could not be reached.'))
			const core = cores.value.find((each) => each.id === coreId)
			if (core === undefined) return yield* new CoreNotOnAccount({ coreId })
			if (!core.certFingerprint)
				return yield* Effect.die(new Error('That Core has not reported its certificate yet.'))
			const target = { coreId, account, fingerprint: core.certFingerprint }
			const route = yield* desktop.ConnectCore({
				...target,
				address: core.address,
				introduced: null,
			})
			const dialer = route.reached === null ? route.dialer : null
			const signedIn = yield* desktop.CheckCoreSession({ coreId, account })
			if (dialer === null && signedIn) return
			const now = yield* Clock.currentTimeMillis
			const last = unanswered.get(coreId)
			const waiting = last !== undefined && now < last.until && Equal.equals(last.core, core)
			if (dialer !== null && waiting) return yield* Effect.die(new Error('That Core is offline.'))
			const { candidates, ticket } = yield* backend
				.ReachCore({ id: coreId, dialer })
				.pipe(Effect.catchTags({ NotFound: () => Effect.fail(new CoreNotOnAccount({ coreId })) }))
			if (dialer !== null) {
				if (candidates === null) {
					unanswered.set(coreId, { core, until: now + UNANSWERED_FOR })
					return yield* Effect.die(new Error('That Core is offline.'))
				}
				unanswered.delete(coreId)
				yield* desktop.ConnectCore({ ...target, address: core.address, introduced: candidates })
			}
			if (!signedIn) yield* desktop.SignInToCore({ ...target, ticket })
		})
		return CoreSocket.of({
			open: Effect.fn('CoreSocket.open')(function* (coreId: string) {
				const account = yield* SubscriptionRef.get(signedIn)
				if (account === null) return yield* Effect.die(new Error('Sign in to reach your Cores.'))
				const socket = yield* host({ coreId, account: account.userId })
				return Socket.make({
					reader: Effect.andThen(
						connect(coreId, account.userId).pipe(
							Effect.catchCause((cause) => Effect.fail(openFailed(cause))),
						),
						socket.reader,
					),
					writer: socket.writer,
				})
			}),
			ended: Effect.fn('CoreSocket.ended')(function* (coreId: string) {
				const account = yield* SubscriptionRef.get(signedIn)
				if (account !== null)
					yield* desktop.SignOutOfCore({ coreId, account: account.userId }).pipe(Effect.orDie)
			}),
		})
	}),
)

/** How a Core is reached: its socket is open, it is not, or it is not on the account. */
export const Reach = Schema.Literals(['online', 'offline', 'notOnAccount'])
export type Reach = typeof Reach.Type

/** An open that failed because the Core is not on the account, which no retry fixes. */
const hopeless = (error: Socket.SocketError) =>
	error.reason._tag === 'SocketOpenError' &&
	Predicate.isTagged(error.reason.cause, 'CoreNotOnAccount')

/**
 * The RPC protocol over the byte socket `open` gives, such as the host's `engine` socket. With
 * `failFast`, calls fail while the socket cannot open instead of waiting for it; it still reopens,
 * unless the Core is not on the account.
 */
export const socketProtocol = <R>(
	open: Effect.Effect<Socket.Socket, never, R>,
	options?: { readonly failFast: boolean },
) =>
	RpcClient.layerProtocolSocket(
		options?.failFast
			? {
					retryTransientErrors: false,
					retryPolicy: Schedule.min([
						Schedule.exponential(1000, 2),
						Schedule.spaced('30 seconds'),
					]).pipe(
						Schedule.while(({ input }: { readonly input: Socket.SocketError }) => !hopeless(input)),
					),
				}
			: { retryTransientErrors: true },
	).pipe(
		Layer.provide(Layer.effect(Socket.Socket)(open)),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)

/**
 * The Reactivity keys of what the Core `coreId` serves. A live feed of it declares them, so it
 * starts again once the Core is reached again after its socket dropped.
 */
export const coreKeys = (coreId: string) => ({ core: [coreId] })

/** What a Core answers: the engine's RPCs and the Core's own, such as its settings. */
export type CoreClient = RpcClient.FromGroup<typeof CoreRpcs, RpcClientError.RpcClientError>

const sessionEnded = (error: unknown) => Predicate.isTagged(error, 'SessionEnded')

const isCall = (value: unknown): value is (...args: ReadonlyArray<unknown>) => unknown =>
	typeof value === 'function'

/**
 * `client`, with each call that fails because this device's session at the Core ended made once
 * more on the client `renewed` gives. A socket carries one session, so the retry needs a new one.
 */
export const renewing = <C extends object>(
	client: C,
	renewed: Effect.Effect<C, never, Scope.Scope>,
): C =>
	new Proxy(client, {
		get: (target, key) => {
			const method: unknown = Reflect.get(target, key)
			if (!isCall(method)) return method
			return (...args: ReadonlyArray<unknown>) => {
				const result = method(...args)
				const again = (core: C) => {
					const call: unknown = Reflect.get(core, key)
					return isCall(call) ? call(...args) : undefined
				}
				if (Stream.isStream(result))
					return Stream.catchIf(result, sessionEnded, () =>
						Stream.unwrap(
							Effect.map(renewed, (core) => {
								const next = again(core)
								return Stream.isStream(next) ? next : result
							}),
						),
					)
				if (Effect.isEffect(result))
					// @effect-diagnostics-next-line anyUnknownInErrorContext:off -- any call of the client, whose types the proxy cannot name
					return Effect.catchIf(result, sessionEnded, () =>
						Effect.scoped(
							Effect.flatMap(renewed, (core) => {
								const next = again(core)
								// @effect-diagnostics-next-line anyUnknownInErrorContext:off -- as above
								return Effect.isEffect(next) ? next : result
							}),
						),
					)
				return result
			}
		},
	})

/**
 * How often a Core that is off is tried when no page watches it. A try can cost two backend
 * requests, and the library asks every Core on each visit.
 */
const UNWATCHED_TRIES = 4

/**
 * One RPC client per Core, kept 5 minutes once unheld. A call refused because the session ended signs
 * in again and is made once more. A socket that dropped or did not open is tried again while
 * `reachable` is read, else `UNWATCHED_TRIES` times per ask. Reopened, it invalidates `coreKeys`.
 */
export class Cores extends Context.Service<
	Cores,
	{
		readonly client: (coreId: string) => Effect.Effect<CoreClient, never, Scope.Scope>
		/** How the Core is reached, now and on each change. Offline once a try fails. */
		readonly reachable: (coreId: string) => Stream.Stream<Reach>
	}
>()('@amberite/client-runtime/core/Cores') {
	static readonly layer = Layer.effect(
		Cores,
		Effect.gen(function* () {
			// Taken here: `RcMap.get` runs the lookup with its caller's services, not this layer's.
			const socket = yield* CoreSocket
			const reactivity = yield* Reactivity.Reactivity
			// Kept across clients: a feed can outlast the client it failed on, and nothing reopens it
			// until some screen reaches the Core again.
			const dropped = new Set<string>()
			const clients = yield* RcMap.make({
				lookup: Effect.fnUntraced(function* (coreId: string) {
					const reach = yield* SubscriptionRef.make<Reach>('online')
					const tries = yield* SubscriptionRef.make({ left: UNWATCHED_TRIES, watching: 0 })
					const mayTry = SubscriptionRef.changes(tries).pipe(
						Stream.filter(({ left, watching }) => left > 0 || watching > 0),
						Stream.runHead,
						Effect.andThen(
							SubscriptionRef.update(tries, (now) => ({ ...now, left: Math.max(0, now.left - 1) })),
						),
					)
					const askAgain = SubscriptionRef.update(tries, (now) => ({
						...now,
						left: UNWATCHED_TRIES,
					}))
					const watch = Effect.acquireRelease(
						SubscriptionRef.update(tries, (now) => ({ ...now, watching: now.watching + 1 })),
						() => SubscriptionRef.update(tries, (now) => ({ ...now, watching: now.watching - 1 })),
					)
					// Every try that ends, failed to open or dropped, runs `onDisconnect`.
					const hooks = Layer.succeed(RpcClient.ConnectionHooks)({
						onConnect: Effect.andThen(
							Effect.andThen(askAgain, SubscriptionRef.set(reach, 'online')),
							Effect.suspend(() =>
								dropped.delete(coreId) ? reactivity.invalidate(coreKeys(coreId)) : Effect.void,
							),
						),
						onDisconnect: Effect.andThen(
							Effect.sync(() => dropped.add(coreId)),
							SubscriptionRef.update(reach, (now) => (now === 'notOnAccount' ? now : 'offline')),
						),
					})
					const open = Effect.map(socket.open(coreId), (opened) =>
						Socket.make({
							reader: Effect.andThen(mayTry, opened.reader).pipe(
								Effect.tapError((error) =>
									hopeless(error) ? SubscriptionRef.set(reach, 'notOnAccount') : Effect.void,
								),
							),
							writer: opened.writer,
						}),
					)
					const protocol = yield* Layer.build(
						socketProtocol(open, { failFast: true }).pipe(Layer.provide(hooks)),
					)
					const core = yield* RpcClient.make(CoreRpcs).pipe(Effect.provide(protocol))
					return { core, reach, askAgain, watch }
				}),
				idleTimeToLive: '5 minutes',
			})
			// Many calls on one socket fail at once when its session ends; the first renews it.
			const renewal = yield* Semaphore.make(1)
			const renewedFrom = new WeakSet<CoreClient>()
			const renew = (coreId: string, failed: CoreClient) =>
				renewal.withPermits(1)(
					Effect.suspend(() => {
						if (renewedFrom.has(failed)) return Effect.void
						renewedFrom.add(failed)
						return socket.ended(coreId).pipe(
							Effect.andThen(RcMap.invalidate(clients, coreId)),
							// Feeds still holding the old client let go of it.
							Effect.andThen(reactivity.invalidate(coreKeys(coreId))),
						)
					}),
				)
			const client = (coreId: string) =>
				Effect.flatMap(RcMap.get(clients, coreId), ({ core, askAgain }) =>
					Effect.as(askAgain, core),
				)
			return Cores.of({
				client: Effect.fn('Cores.client')(function* (coreId: string) {
					const core = yield* client(coreId)
					return renewing(core, Effect.andThen(renew(coreId, core), client(coreId)))
				}),
				reachable: (coreId) =>
					Stream.unwrap(
						Effect.flatMap(RcMap.get(clients, coreId), ({ reach, watch }) =>
							Effect.as(watch, SubscriptionRef.changes(reach).pipe(Stream.changes)),
						),
					),
			})
		}),
	)
}
