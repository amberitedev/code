import { Paths } from '@amberite/contracts/backend'
import * as CloudflareTracer from '@effect/platform-cloudflare/CloudflareTracer'
import { Cause, Context, Effect, Layer } from 'effect'
import {
	Headers,
	HttpMiddleware,
	HttpRouter,
	HttpServerRequest,
	HttpServerResponse,
} from 'effect/http'

import { tokenOf } from './common/auth'
import { reportError } from './common/sentry'
import { Bindings, CallerIp, isolateServices, Origin, WaitUntil } from './common/services'
import type { Env } from './common/types'
import { linkCore } from './cores/link'
import { waitForSignIn } from './cores/sign-in'
import { serveRpc } from './rpc'
import { getIcon } from './sharing/shares'
import { getAvatar } from './social'
import { friendsSocket } from './social/socket'
export { CoreLink } from './cores/link'
export { CoreSignIn } from './cores/sign-in'
export { FriendsHub } from './social/socket'

const webRequest = Effect.orDie(
	Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
		HttpServerRequest.toWeb(request),
	),
)

/** How a plain route answers a contract error: its tag and message, with the HTTP status. */
const STATUS: Record<string, number> = {
	InvalidCredentials: 401,
	AccountLocked: 403,
	NotFound: 404,
	CodeExpired: 410,
	CoreRemoved: 410,
}

/** A plain route: a socket or an image, answered as the Web `Response` it makes. */
const plain = <E extends { readonly _tag: string; readonly message: string }, R>(
	answer: Effect.Effect<Response, E, R>,
) =>
	answer.pipe(
		Effect.map((response) => HttpServerResponse.raw(response)),
		Effect.catch(({ _tag, message }) =>
			Effect.succeed(
				HttpServerResponse.jsonUnsafe({ _tag, message }, { status: STATUS[_tag] ?? 400 }),
			),
		),
	)

/** A path parameter the router matched, which its pattern always names. */
const param = (name: string) => Effect.map(HttpRouter.params, (params) => params[name] ?? '')

const routes = Layer.mergeAll(
	HttpRouter.add('POST', Paths.rpc, serveRpc),
	HttpRouter.add(
		'GET',
		Paths.waitForSignIn,
		plain(
			Effect.flatMap(webRequest, (request) =>
				waitForSignIn(request, tokenOf(Headers.fromInput(request.headers))),
			),
		),
	),
	HttpRouter.add('GET', Paths.linkCore, plain(Effect.flatMap(webRequest, linkCore))),
	HttpRouter.add('GET', Paths.friends, plain(Effect.flatMap(webRequest, friendsSocket))),
	HttpRouter.add(
		'GET',
		'/v1/icons/:id/:upload',
		plain(Effect.flatMap(Effect.all({ id: param('id'), upload: param('upload') }), getIcon)),
	),
	HttpRouter.add(
		'GET',
		'/avatars/:userId/:revision',
		plain(
			Effect.flatMap(
				Effect.all({ userId: param('userId'), revision: param('revision') }),
				getAvatar,
			),
		),
	),
)

/** Whether a browser page at `origin` may call this backend. */
const corsOrigin = (env: Env) => (origin: string) => {
	if ((env.CORS_ORIGINS ?? '').split(',').includes(origin)) return true
	if (env.LOCAL_DEV !== 'true') return false
	if (origin === 'tauri://localhost') return true
	try {
		const { hostname } = new URL(origin)
		return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost')
	} catch {
		return false
	}
}

// A socket's upgrade answer goes out untouched: adding a header to it copies the `Response`,
// which drops its socket.
const cors = HttpRouter.middleware(
	(app) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest
			if (request.headers.upgrade?.toLowerCase() === 'websocket') return yield* app
			return yield* HttpMiddleware.cors({
				allowedOrigins: corsOrigin(yield* Bindings),
				allowedMethods: ['GET', 'POST'],
				allowedHeaders: [
					'authorization',
					'content-type',
					'x-local-dev-secret',
					'traceparent',
					'b3',
				],
			})(app)
		}),
	{ global: true },
)

/** Anything that died outside a call is reported, and answered without saying what went wrong. */
const reported = HttpRouter.middleware(
	(app) =>
		Effect.catchCause(app, (cause) =>
			Effect.gen(function* () {
				if (!Cause.hasDies(cause) || Cause.hasInterrupts(cause))
					return yield* Effect.failCause(cause)
				const request = yield* HttpServerRequest.HttpServerRequest
				const url = new URL(request.url, yield* Origin)
				const site = { method: request.method, url: url.origin + url.pathname }
				const error = Cause.squash(cause)
				console.error('Backend request failed', site.method, url.pathname, error)
				reportError(error, site, yield* Bindings, yield* WaitUntil)
				return HttpServerResponse.text('An internal error occurred', { status: 500 })
			}),
		),
	{ global: true },
)

const app = Layer.mergeAll(routes, cors, reported)

/**
 * The app, built once per isolate on its first request: Workers forbids timers at global scope.
 * What changes with each request comes with it as context.
 */
const makeHandler = (env: Env) =>
	HttpRouter.toWebHandler(Layer.mergeAll(app, isolateServices(env), CloudflareTracer.layer), {
		disableLogger: true,
	}).handler

let handler: ReturnType<typeof makeHandler> | undefined

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		handler ??= makeHandler(env)
		return handler(
			request,
			Context.make(Origin, new URL(request.url).origin).pipe(
				Context.add(CallerIp, request.headers.get('cf-connecting-ip')),
				Context.add(WaitUntil, (promise: Promise<unknown>) => ctx.waitUntil(promise)),
			),
		)
	},
} satisfies ExportedHandler<Env>
