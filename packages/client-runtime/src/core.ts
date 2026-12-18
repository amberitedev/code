import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RcMap from 'effect/RcMap'
import type * as Scope from 'effect/Scope'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'
import { Socket } from 'effect/socket'

import { Backend } from './backend.ts'
import { Desktop } from './desktop.ts'
import { Session } from './session.ts'

/**
 * Opens a byte socket to the Core `coreId`. Each host provides it, as `Socket.WebSocketConstructor`
 * is provided: the desktop through the `connect` tunnel its Rust opens, the website over a
 * websocket. Each open is a fresh stream, so the RPC client reconnects when one drops.
 */
export class CoreSocket extends Context.Service<
	CoreSocket,
	(coreId: string) => Effect.Effect<Socket.Socket>
>()('@amberite/client-runtime/core/CoreSocket') {}

/**
 * The desktop's `CoreSocket`, over the host's own: before a socket opens, the host's Rust connects
 * to the Core, and signs in with a ticket from the backend when this device holds no session
 * there. A Core on another network answers only devices the backend introduced, so a Core not
 * reached is introduced and dialed again.
 */
export const connectingCoreSocket = Layer.effect(
	CoreSocket,
	Effect.gen(function* () {
		const open = yield* CoreSocket
		const desktop = yield* Desktop
		const backend = yield* Backend
		const { signedIn } = yield* Session
		const connect = Effect.fn('CoreSocket.connect')(function* (coreId: string) {
			const account = yield* SubscriptionRef.get(signedIn)
			if (account === null) return yield* Effect.die(new Error('Sign in to reach your Cores.'))
			const core = (yield* backend.ListCores()).find((each) => each.id === coreId)
			if (!core?.certFingerprint)
				return yield* Effect.die(new Error('That Core has not reported its certificate yet.'))
			const target = {
				coreId,
				account: account.userId,
				fingerprint: core.certFingerprint,
			}
			const route = yield* desktop.ConnectCore({
				...target,
				address: core.address,
				introduced: null,
			})
			if (route.reached === null && route.dialer !== null) {
				const { candidates } = yield* backend.Introduce({ id: coreId, dialer: route.dialer })
				yield* desktop.ConnectCore({ ...target, address: core.address, introduced: candidates })
			}
			if (!(yield* desktop.CheckCoreSession({ coreId, account: account.userId }))) {
				const { ticket } = yield* backend.IssueTicket({ id: coreId })
				yield* desktop.SignInToCore({ ...target, ticket })
			}
		})
		return CoreSocket.of((coreId) =>
			connect(coreId).pipe(Effect.orDie, Effect.andThen(open(coreId))),
		)
	}),
)

/** The RPC protocol over the byte socket `open` gives, such as the host's `engine` socket. */
export const socketProtocol = <R>(open: Effect.Effect<Socket.Socket, never, R>) =>
	RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
		Layer.provide(Layer.effect(Socket.Socket)(open)),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)

/** What a Core answers: the engine's RPCs and the Core's own, such as its settings. */
export type CoreClient = RpcClient.FromGroup<typeof CoreRpcs, RpcClientError.RpcClientError>

/** One RPC client per Core, opened on first use and closed once no scope holds it. */
export class Cores extends Context.Service<
	Cores,
	{ readonly client: (coreId: string) => Effect.Effect<CoreClient, never, Scope.Scope> }
>()('@amberite/client-runtime/core/Cores') {
	static readonly layer = Layer.effect(
		Cores,
		Effect.gen(function* () {
			// Taken here: `RcMap.get` runs the lookup with its caller's services, which may hold the
			// host's own `CoreSocket` rather than the one given to this layer.
			const open = yield* CoreSocket
			const clients = yield* RcMap.make({
				lookup: (coreId: string) =>
					Effect.flatMap(Layer.build(socketProtocol(open(coreId))), (protocol) =>
						RpcClient.make(CoreRpcs).pipe(Effect.provide(protocol)),
					),
			})
			return Cores.of({
				client: Effect.fn('Cores.client')((coreId: string) => RcMap.get(clients, coreId)),
			})
		}),
	)
}
