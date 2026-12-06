import { Cause, Effect, Layer } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { type RpcGroup, RpcSerialization, RpcServer, RpcTest } from 'effect/rpc'

import { accountHandlers } from './accounts'
import { authLayer } from './common/auth'
import { internalError } from './common/failure'
import { type CallSite, reportError } from './common/sentry'
import { Bindings, WaitUntil } from './common/services'
import { coreHandlers } from './cores'
import { devHandlers } from './dev'
import { Reported, Served } from './served'
import { sharingHandlers } from './sharing'
import { socialHandlers } from './social'

const handlers = Served.toLayer({
	...accountHandlers,
	...coreHandlers,
	...devHandlers,
	...sharingHandlers,
	...socialHandlers,
})

const reported = (site: (tag: string) => CallSite) =>
	Layer.effect(Reported)(
		Effect.gen(function* () {
			const env = yield* Bindings
			const waitUntil = yield* WaitUntil
			return (effect, { rpc }) =>
				Effect.catchCause(effect, (cause) => {
					if (!Cause.hasDies(cause) || Cause.hasInterrupts(cause)) return Effect.failCause(cause)
					const error = Cause.squash(cause)
					const where = site(rpc._tag)
					console.error('Backend call failed', where.method, where.url, error)
					reportError(error, where, env, waitUntil)
					return Effect.fail(internalError())
				})
		}),
	)

/** Everything a call needs besides the request's services: its handler, credentials and reports. */
const callLayer = (site: (tag: string) => CallSite) =>
	Layer.mergeAll(handlers, authLayer, reported(site))

/** One request over 6 MiB is refused unread: no call takes more, a version manifest least of all. */
export const MAX_RPC_BODY = 6 * 1024 * 1024

/**
 * The most calls one request carries. A Worker request's calls share one budget of CPU and D1
 * queries, which heavy calls can still exhaust, so this bounds how much one failed request loses.
 */
const MAX_CALLS = 10

/** JSON, refusing a batch of more than {@link MAX_CALLS} calls. */
const serialization = Layer.succeed(RpcSerialization.RpcSerialization)({
	...RpcSerialization.json,
	makeUnsafe: () => {
		const parser = RpcSerialization.json.makeUnsafe()
		return {
			...parser,
			decode: (data) => {
				const messages = parser.decode(data)
				if (messages.length > MAX_CALLS)
					throw new Error(`A request carries at most ${MAX_CALLS} calls`)
				return messages
			},
		}
	},
})

/**
 * Answers a request to the RPC endpoint. A server per request: Workers ties every promise to the
 * request that made it, so a server shared across requests would hang on another's I/O.
 */
export const serveRpc = (request: Request, origin: string) =>
	Effect.gen(function* () {
		const answer = yield* RpcServer.toHttpEffect(Served, { disableFatalDefects: true })
		const response = yield* Effect.provideService(
			answer,
			HttpServerRequest.HttpServerRequest,
			HttpServerRequest.fromWeb(request),
		)
		return HttpServerResponse.toWeb(
			HttpServerResponse.setHeader(response, 'cache-control', 'no-store'),
		)
	}).pipe(
		Effect.scoped,
		Effect.provide(
			Layer.mergeAll(
				callLayer((tag) => ({ method: 'POST', url: `${origin}/rpc/${tag}` })),
				serialization,
			),
		),
	)

/**
 * Makes the call `tag` in this Worker, through the same credential checks and reports as the RPC
 * endpoint. `payload` must already be decoded: nothing between here and the handler checks it.
 */
export const callRpc = (
	site: CallSite,
	tag: string,
	payload: unknown,
	headers: globalThis.Headers,
) =>
	Effect.gen(function* () {
		const client = yield* RpcTest.makeClient(Served, { flatten: true, disableFatalDefects: true })
		// The REST shim matched `tag` and decoded `payload` as that call's, which it cannot type.
		return yield* client(tag as RpcGroup.Rpcs<typeof Served>['_tag'], payload as never, { headers })
	}).pipe(Effect.scoped, Effect.provide(callLayer(() => site)))
