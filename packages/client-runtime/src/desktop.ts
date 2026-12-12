import { DesktopRpcs } from '@amberite/contracts/desktop'
import { Context, Layer } from 'effect'
import { RpcClient, type RpcClientError } from 'effect/rpc'

/**
 * The desktop host's own RPCs, as an RPC client: what only the App's Rust answers, such as how its
 * start is going.
 *
 * ```ts
 * const desktop = yield* Desktop
 * yield* Stream.runForEach(desktop.WatchStartup(), Effect.log)
 * ```
 */
export class Desktop extends Context.Service<
	Desktop,
	RpcClient.FromGroup<typeof DesktopRpcs, RpcClientError.RpcClientError>
>()('client-runtime/Desktop') {
	/** Over the host's `RpcClient.Protocol`, which `TauriServices.layer` gives the App's window. */
	static readonly layer = Layer.effect(Desktop, RpcClient.make(DesktopRpcs))
}
