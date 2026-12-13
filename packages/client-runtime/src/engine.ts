import { EngineRpcs } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as Layer from 'effect/Layer'
import { RpcClient, type RpcClientError } from 'effect/rpc'

/** This machine's engine, as an RPC client. The website has none. */
export class Engine extends Context.Service<
	Engine,
	RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>
>()('@amberite/client-runtime/engine') {
	/** Over an `RpcClient.Protocol`: on the desktop, `socketProtocol` over the host's `engine` socket. */
	static readonly layer = Layer.effect(Engine, RpcClient.make(EngineRpcs))
}
