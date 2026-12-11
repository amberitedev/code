import { Cause, Effect, Layer } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { RpcSerialization, RpcServer } from 'effect/rpc'

import { accountHandlers } from './accounts'
import { authLayer } from './common/auth'
import { reportError } from './common/sentry'
import { Bindings, first, Origin, WaitUntil } from './common/services'
import { coreHandlers } from './cores'
import { devHandlers } from './dev'
import { Reported, Served } from './served'
import { sharingHandlers } from './sharing'
import { socialHandlers } from './social'

const handlers = Served.toLayer({
	CheckHealth: () => first`SELECT 1 FROM users LIMIT 1`.pipe(Effect.asVoid),
	...accountHandlers,
	...coreHandlers,
	...devHandlers,
	...sharingHandlers,
	...socialHandlers,
})

/**
 * A call that died is reported to Sentry with the call's name, never its payload or headers, and
 * answered as a defect that says nothing of what went wrong.
 */
const reported = Layer.effect(Reported)(
	Effect.gen(function* () {
		const env = yield* Bindings
		const waitUntil = yield* WaitUntil
		const origin = yield* Origin
		return (effect, { rpc }) =>
			Effect.catchCause(effect, (cause) => {
				if (!Cause.hasDies(cause) || Cause.hasInterrupts(cause)) return Effect.failCause(cause)
				const error = Cause.squash(cause)
				const site = { method: 'POST', url: `${origin}/rpc/${rpc._tag}` }
				console.error('Backend call failed', site.url, error)
				reportError(error, site, env, waitUntil)
				return Effect.die(new Error('An internal error occurred'))
			})
	}),
)

/** One request over 6 MiB is refused unread: no call takes more, a version manifest least of all. */
const MAX_RPC_BODY = 6 * 1024 * 1024

/**
 * JSON, one call per request. Cloudflare's limits (D1 queries, subrequests, CPU) are per request,
 * so calls batched into one would share one call's budget and could pass it together.
 */
const serialization = Layer.succeed(RpcSerialization.RpcSerialization)({
	...RpcSerialization.json,
	makeUnsafe: () => {
		const parser = RpcSerialization.json.makeUnsafe()
		return {
			...parser,
			decode: (data) => {
				const messages = parser.decode(data)
				if (messages.length > 1) throw new Error('A request carries one call')
				return messages
			},
		}
	},
})

/** The bytes of `request`'s body, or null past `limit`, read no further than that. */
const readBytes = (request: Request, limit: number) =>
	Effect.gen(function* () {
		if (Number(request.headers.get('content-length')) > limit) return null
		const reader = request.body?.getReader()
		if (!reader) return new Uint8Array()
		const chunks: Uint8Array[] = []
		let size = 0
		while (true) {
			const { done, value } = yield* Effect.promise(() => reader.read())
			if (done) break
			size += value.byteLength
			if (size > limit) {
				yield* Effect.promise(() => reader.cancel())
				return null
			}
			chunks.push(value)
		}
		const bytes = new Uint8Array(size)
		let offset = 0
		for (const chunk of chunks) {
			bytes.set(chunk, offset)
			offset += chunk.length
		}
		return bytes
	})

/**
 * Answers a request to the RPC endpoint. A server per request: Workers ties every promise to the
 * request that made it, so a server shared across requests would hang on another's I/O.
 */
export const serveRpc = Effect.gen(function* () {
	const request = yield* Effect.orDie(
		Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
			HttpServerRequest.toWeb(request),
		),
	)
	const body = yield* readBytes(request, MAX_RPC_BODY)
	if (!body) return HttpServerResponse.text('Request body too large', { status: 413 })
	const answer = yield* RpcServer.toHttpEffect(Served, { disableFatalDefects: true })
	const response = yield* Effect.provideService(
		answer,
		HttpServerRequest.HttpServerRequest,
		HttpServerRequest.fromWeb(new Request(request, { body })),
	)
	return HttpServerResponse.setHeader(response, 'cache-control', 'no-store')
}).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(handlers, authLayer, reported, serialization)))
