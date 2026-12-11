import { TauriSocket } from '@rsfx/platform-tauri'
import { Layer } from 'effect'
import { RpcClient, RpcSerialization } from 'effect/rpc'

/**
 * How the App reaches the Core `coreId`: an RPC socket the desktop host's Rust opens (the
 * `connect` tunnel, registered as `core`) and passes through unchanged. Each read opens a new
 * stream, so the client reconnects when one drops. The website swaps in its own transport.
 *
 * The Core's and the engine's contracts have no RPC groups yet. When they land, a `Cores` service
 * here keeps one `RpcClient.make(CoreRpcs)` per connected Core, each over this layer.
 */
export const coreProtocol = (coreId: string) =>
	RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
		Layer.provide(TauriSocket.layer(`core/${coreId}`)),
		// A byte stream has no messages of its own, so the serialization frames them.
		Layer.provide(RpcSerialization.layerNdjson),
	)

