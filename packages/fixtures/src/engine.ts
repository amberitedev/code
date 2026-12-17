// The engine's RPCs (`EngineRpcs`) on an App or a Core, at `/rpc` on the same API `call` reaches.

import { EngineRpcs } from '@amberite/contracts/engine'
import * as NodeStream from 'node:stream'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { FetchHttpClient } from 'effect/http'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { open, reach } from './call.ts'
import { type App, type Core, FixtureError } from './context.ts'

export type Engine = RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>

/**
 * Runs `use` with a client of `who`'s engine: an App's as its user, a Core's as its owner. A
 * failure throws with the engine's own message.
 */
export async function engine<A, E>(
	who: App | Core,
	use: (rpc: Engine) => Effect.Effect<A, E>,
): Promise<A> {
	const target = await reach(who, { auth: 'session', dangerous: false })
	// Node's fetch cannot trust a Core's own certificate; `open` can. The body streams through, so a
	// watch delivers each change as it comes.
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input)
		const response = await open(url, {
			method: init?.method ?? 'POST',
			headers: target.headers,
			body: init?.body == null ? undefined : await new Response(init.body).text(),
		})
		// A watch may stay quiet for minutes; the caller's own timeout bounds it.
		response.setTimeout(0)
		return new Response(NodeStream.Readable.toWeb(response), {
			status: response.statusCode ?? 0,
		})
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
	throw new FixtureError({
		message: `The engine on ${target.name} failed: ${Cause.pretty(exit.cause)}`,
	})
}
