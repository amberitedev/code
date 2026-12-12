// The engine's RPCs (`EngineRpcs`) on an App or a Core, at `/rpc` on the same API `call` reaches.

import { EngineRpcs } from '@amberite/contracts/engine'
import { Cause, Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { reach, send } from './call.ts'
import { type App, type Core, FixtureError } from './context.ts'

export type Engine = RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>

/**
 * Runs `use` with a client of `who`'s engine: an App's as its user, a Core's as its owner. A
 * failure throws with the engine's own message.
 *
 * ```ts
 * const instances = await engine(app, (rpc) => rpc.ListInstances())
 * ```
 */
export async function engine<A, E>(
	who: App | Core,
	use: (rpc: Engine) => Effect.Effect<A, E>,
): Promise<A> {
	const target = await reach(who, { auth: 'session', dangerous: false })
	// Node's fetch cannot trust a Core's own certificate; `send` can.
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input)
		const answer = await send(url, {
			method: init?.method ?? 'POST',
			headers: target.headers,
			body: init?.body == null ? undefined : await new Response(init.body).text(),
		})
		return new Response(answer.text, { status: answer.status })
	}
	const protocol = RpcClient.layerProtocolHttp({ url: `${target.base}/rpc` }).pipe(
		Layer.provide([FetchHttpClient.layer, RpcSerialization.layerNdjson]),
	)
	const exit = await Effect.runPromiseExit(
		RpcClient.make(EngineRpcs).pipe(
			Effect.flatMap(use),
			Effect.scoped,
			Effect.provide(protocol),
			Effect.provideService(FetchHttpClient.Fetch, fetch),
		),
	)
	if (exit._tag === 'Success') return exit.value
	throw new FixtureError(`The engine on ${target.name} failed: ${Cause.pretty(exit.cause)}`)
}
