import { DesktopRpcs } from '@amberite/contracts/desktop'
import * as Context from 'effect/Context'
import * as Layer from 'effect/Layer'
import { RpcClient, type RpcClientError } from 'effect/rpc'

/**
 * The desktop host's own RPCs, as an RPC client: what only the App's Rust answers, such as how its
 * start is going.
 */
export class Desktop extends Context.Service<
	Desktop,
	RpcClient.FromGroup<typeof DesktopRpcs, RpcClientError.RpcClientError>
>()('@amberite/client-runtime/desktop') {
	/** Over the host's `RpcClient.Protocol`, which `TauriServices.layer` gives the App's window. */
	static readonly layer = Layer.effect(Desktop, RpcClient.make(DesktopRpcs))
}
