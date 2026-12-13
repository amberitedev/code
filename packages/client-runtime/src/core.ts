import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { RpcClient, RpcSerialization } from 'effect/rpc'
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

/**
 * The RPC protocol to the Core `coreId`, over the host's `CoreSocket`.
 *
 * It carries the engine's `EngineRpcs`; the Core's own contract has no RPC group yet. A `Cores`
 * service here will keep one client per connected Core, each over this layer.
 */
export const coreProtocol = (coreId: string) =>
	RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
		Layer.provide(Layer.effect(Socket.Socket)(Effect.flatMap(CoreSocket, (open) => open(coreId)))),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)
