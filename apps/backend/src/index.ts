import { Paths } from '@amberite/contracts/backend'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { tokenOf } from './common/auth'
import { CallerIp, Origin, WaitUntil } from './common/services'
import type { Env } from './common/types'
import { linkCore } from './cores/link'
import { waitForSignIn } from './cores/sign-in'
import { answerRpc, services } from './rpc'
import { getIcon } from './sharing/shares'
import { getAvatar } from './social'
import { friendsSocket } from './social/socket'
import { warmUp } from './warm'
export { CoreLink } from './cores/link'
export { CoreSignIn } from './cores/sign-in'
export { FriendsHub } from './social/socket'

// Only slower without it. A start that throws takes every call down, and one bad secret is enough.
await warmUp().catch((error: unknown) => Effect.runSync(Effect.logError('Warm-up failed', error)))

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
const corsOrigin = (env: Env, origin: string) => {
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

const corsHeaders = (env: Env, request: Request): Record<string, string> => {
	const origin = request.headers.get('origin')
	return {
		vary: 'Origin',
		...(origin !== null && corsOrigin(env, origin) && { 'access-control-allow-origin': origin }),
	}
}

const PREFLIGHT = {
	'access-control-allow-methods': 'GET, POST',
	'access-control-allow-headers': 'authorization,content-type,x-local-dev-secret,traceparent,b3',
	// Browsers ask again after seconds without it, and every ask is a request of the Free plan's day.
	'access-control-max-age': '7200',
}

/** Effect's client posts to its URL with a slash behind it. */
const isRpc = (path: string) => path === Paths.rpc || path === `${Paths.rpc}/`

/**
 * The plain routes, built once per isolate as it starts. What changes with each request comes with
 * it as context.
 */
const { handler } = HttpRouter.toWebHandler(
	routes.pipe(Layer.provideMerge(Layer.succeedContext(services))),
	{ disableLogger: true },
)

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url)
		const cors = corsHeaders(env, request)
		if (request.method === 'OPTIONS')
			return new Response(null, { status: 204, headers: { ...cors, ...PREFLIGHT } })
		const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
		const own = Context.make(Origin, url.origin).pipe(
			Context.add(CallerIp, request.headers.get('cf-connecting-ip')),
			Context.add(WaitUntil, waitUntil),
		)
		const response =
			request.method === 'POST' && isRpc(url.pathname)
				? await answerRpc(
						request,
						Context.merge(
							services,
							// What an error report reads the method of.
							Context.add(
								own,
								HttpServerRequest.HttpServerRequest,
								HttpServerRequest.fromWeb(request),
							),
						),
						waitUntil,
					)
				: await handler(request, own)
		// A copy of an upgrade answer has no socket.
		if (response.webSocket) return response
		const answered = new Response(response.body, response)
		for (const [name, value] of Object.entries(cors)) answered.headers.set(name, value)
		return answered
	},
} satisfies ExportedHandler<Env>
