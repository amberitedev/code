import { Paths } from '@amberite/contracts/backend'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Rpc, RpcSerialization, RpcServer } from 'effect/rpc'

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

// Compiles every call's payload decoder and answer encoders as the isolate starts, which Workers
// don't bill, so no call's first request pays for it. Effect caches what it compiles by schema, and
// the server's codecs are built from the same schemas. Each input is wrong on purpose: reaching the
// check compiles it.
for (const rpc of Served.requests.values()) {
	Schema.decodeExit(RpcSerialization.json.codecFor(rpc.payloadSchema))(undefined as never)
	const encode = Schema.encodeUnknownExit(RpcSerialization.json.codecFor(Rpc.exitSchema(rpc)))
	encode(Exit.succeed(undefined))
	encode(Exit.fail(undefined))
}

/**
 * A call that died is reported to Sentry with the call's name, never its payload or headers, and
 * answered as a defect that says nothing of what went wrong.
 */
const reported = Layer.effect(Reported)(
	Effect.gen(function* () {
		const env = yield* Bindings
		return (effect, { rpc }) =>
			Effect.catchCause(effect, (cause) =>
				Effect.gen(function* () {
					if (!Cause.hasDies(cause) || Cause.hasInterrupts(cause))
						return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					const site = { method: 'POST', url: `${yield* Origin}/rpc/${rpc._tag}` }
					yield* Effect.logError('Backend call failed', site.url, error)
					yield* reportError(error, site, env, yield* WaitUntil)
					return yield* Effect.die(new Error('An internal error occurred'))
				}),
			)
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

/**
 * The bytes of `request`'s body, or null past `limit`, read no further than that. Read whole when
 * its length is known, which the runtime holds it to; chunk by chunk otherwise.
 */
async function readBytes(request: Request, limit: number) {
	const length = request.headers.get('content-length')
	if (length !== null)
		return Number(length) > limit ? null : new Uint8Array(await request.arrayBuffer())
	const reader = request.body?.getReader()
	if (!reader) return new Uint8Array()
	const chunks: Uint8Array[] = []
	let size = 0
	while (true) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > limit) {
			await reader.cancel()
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
}

/**
 * The RPC endpoint, served by one server for the isolate. Each call's handler runs with its
 * request's context, which holds what that request set (`Origin`, `CallerIp`, `WaitUntil`).
 */
export const rpcRoute = HttpRouter.use((router) =>
	Effect.gen(function* () {
		const answer = yield* RpcServer.toHttpEffect(Served, { disableFatalDefects: true })
		yield* router.add(
			'POST',
			Paths.rpc,
			Effect.gen(function* () {
				const request = yield* Effect.orDie(
					Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
						HttpServerRequest.toWeb(request),
					),
				)
				const body = yield* Effect.promise(() => readBytes(request, MAX_RPC_BODY))
				if (!body) return HttpServerResponse.text('Request body too large', { status: 413 })
				const response = yield* Effect.provideService(
					answer,
					HttpServerRequest.HttpServerRequest,
					HttpServerRequest.fromWeb(new Request(request, { body })),
				)
				return HttpServerResponse.setHeader(response, 'cache-control', 'no-store')
			}).pipe(Effect.scoped),
		)
	}),
).pipe(Layer.provide(Layer.mergeAll(handlers, authLayer, reported, serialization)))
