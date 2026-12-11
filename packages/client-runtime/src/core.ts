import { Context, Effect, Layer } from 'effect'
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
>()('client-runtime/CoreSocket') {}

/**
 * The RPC protocol to the Core `coreId`, over the host's `CoreSocket`.
 *
 * The Core's and the engine's contracts have no RPC groups yet. When they land, a `Cores` service
 * here keeps one `RpcClient.make(CoreRpcs)` per connected Core, each over this layer.
 */
export const coreProtocol = (coreId: string) =>
	RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
		Layer.provide(Layer.effect(Socket.Socket)(Effect.flatMap(CoreSocket, (open) => open(coreId)))),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)
