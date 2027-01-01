import { EngineRpcs } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { RpcClient, type RpcClientError } from 'effect/rpc'
import type { Socket } from 'effect/socket'

import { explaining } from './calls.ts'
import { socketProtocol } from './core.ts'

/** Opens a byte socket to this machine's engine. Each host provides it, as it does `CoreSocket`. */
export class EngineSocket extends Context.Service<EngineSocket, Effect.Effect<Socket.Socket>>()(
	'@amberite/client-runtime/engine/EngineSocket',
) {}

/** This machine's engine, as an RPC client. The website has none. */
export class Engine extends Context.Service<
	Engine,
	RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>
>()('@amberite/client-runtime/engine') {
	/** Over the host's `EngineSocket`. */
	static readonly layer = Layer.effect(
		Engine,
		Effect.map(RpcClient.make(EngineRpcs), (client) => explaining('app', client)),
	).pipe(Layer.provide(socketProtocol(Effect.flatten(EngineSocket))))
}
