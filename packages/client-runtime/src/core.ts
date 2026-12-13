import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RcMap from 'effect/RcMap'
import type * as Scope from 'effect/Scope'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'
import { Socket } from 'effect/socket'

/**
 * Opens a byte socket to the Core `coreId`. Each host provides it, as `Socket.WebSocketConstructor`
 * is provided: the desktop through the `connect` tunnel its Rust opens, the website over a
 * websocket. Each open is a fresh stream, so the RPC client reconnects when one drops.
 */
export class CoreSocket extends Context.Service<
	CoreSocket,
	(coreId: string) => Effect.Effect<Socket.Socket>
>()('@amberite/client-runtime/core/CoreSocket') {}

/** The RPC protocol over the byte socket `open` gives, such as the host's `engine` socket. */
export const socketProtocol = <R>(open: Effect.Effect<Socket.Socket, never, R>) =>
	RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
		Layer.provide(Layer.effect(Socket.Socket)(open)),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)

/** The RPC protocol to the Core `coreId`, over the host's `CoreSocket`. */
export const coreProtocol = (coreId: string) =>
	socketProtocol(Effect.flatMap(CoreSocket, (open) => open(coreId)))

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
			const clients = yield* RcMap.make({
				lookup: (coreId: string) =>
					Effect.flatMap(Layer.build(coreProtocol(coreId)), (protocol) =>
						RpcClient.make(CoreRpcs).pipe(Effect.provide(protocol)),
					),
			})
			return Cores.of({
				client: Effect.fn('Cores.client')((coreId: string) => RcMap.get(clients, coreId)),
			})
		}),
	)
}
