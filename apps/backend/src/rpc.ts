import { Paths } from '@amberite/contracts/backend'
import * as ByteSize from 'effect/ByteSize'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as ErrorReporter from 'effect/ErrorReporter'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Rpc, RpcSerialization, RpcServer } from 'effect/rpc'

import { accountHandlers } from './accounts'
import { authLayer } from './common/auth'
import { ReportedPath } from './common/sentry'
import { first } from './common/services'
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

// What a call that died answers: nothing of what went wrong. It is marked so the server's own report
// of it is skipped, since `reported` reported the defect it replaces.
const internalError = () =>
	Object.assign(new Error('An internal error occurred'), { [ErrorReporter.ignore]: true })

/**
 * A call that died is reported with the call's name, never its payload or headers, and answered as
 * a defect that says nothing of what went wrong.
 */
const reported = Layer.succeed(Reported)((effect, { rpc }) =>
	Effect.catchCauseIf(
		effect,
		(cause) => Cause.hasDies(cause) && !Cause.hasInterrupts(cause),
		(cause) =>
			ErrorReporter.report(cause).pipe(
				Effect.provideService(ReportedPath, `/rpc/${rpc._tag}`),
				Effect.andThen(Effect.die(internalError())),
			),
	),
)

/** One request over 6 MiB is refused unread: no call takes more, a version manifest least of all. */
const MAX_RPC_BODY = ByteSize.mebibytes(6)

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
				// Read before the server does, which reuses it: a body too large fails here, as a 413.
				yield* (yield* HttpServerRequest.HttpServerRequest).arrayBuffer
				const response = yield* answer
				return HttpServerResponse.setHeader(response, 'cache-control', 'no-store')
			}).pipe(Effect.scoped, Effect.provideService(HttpServerRequest.MaxBodySize, MAX_RPC_BODY)),
		)
	}),
).pipe(Layer.provide(Layer.mergeAll(handlers, authLayer, reported, serialization)))
