import { Cause, Effect } from 'effect'

import { internalError, notFound } from './common/failure'
import { reportError } from './common/sentry'
import { CallerIp, Origin, WaitUntil, requestServices } from './common/services'
import type { Env } from './common/types'
import { failureResponse, readBytes, serveRest, tooLarge } from './rest'
import { MAX_RPC_BODY, serveRpc } from './rpc'
export { CoreLink } from './cores/link'
export { CoreSignIn } from './cores/sign-in'
export { FriendsHub } from './social/socket'

/** The Worker's answer to `request`: an RPC call, or a route of the REST wire. */
const answer = (request: Request, env: Env) =>
	Effect.gen(function* () {
		if (request.method === 'OPTIONS') return new Response(null, { status: 204 })
		const url = new URL(request.url)
		// Effect's HTTP client asks for `/rpc/` when given `/rpc`.
		if (/^\/rpc\/?$/.test(url.pathname) && request.method === 'POST') {
			const body = yield* readBytes(request, MAX_RPC_BODY)
			if (!body) return tooLarge()
			return yield* serveRpc(new Request(request, { body }), url.origin)
		}
		return (yield* serveRest(request)) ?? failureResponse(notFound())
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.map(WaitUntil, (waitUntil) => {
				const error = Cause.squash(cause)
				const url = new URL(request.url)
				const site = { method: request.method, url: url.origin + url.pathname }
				console.error('Backend request failed', site.method, url.pathname, error)
				reportError(error, site, env, waitUntil)
				return failureResponse(internalError())
			}),
		),
	)

function corsOrigin(request: Request, env: Env): string | null {
	const origin = request.headers.get('Origin')
	if (!origin) return null
	if ((env.CORS_ORIGINS ?? '').split(',').includes(origin)) return origin
	if (env.LOCAL_DEV === 'true') {
		try {
			const parsed = new URL(origin)
			if (
				['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
				parsed.hostname.endsWith('.localhost') ||
				origin === 'tauri://localhost'
			)
				return origin
		} catch {
			return null
		}
	}
	return null
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
		const response = await Effect.runPromise(
			answer(request, env).pipe(
				Effect.provideContext(requestServices(env, waitUntil)),
				Effect.provideService(Origin, new URL(request.url).origin),
				Effect.provideService(CallerIp, request.headers.get('cf-connecting-ip')),
			),
		)
		if (response.status === 101) return response
		const origin = corsOrigin(request, env)
		if (origin) {
			response.headers.set('Access-Control-Allow-Origin', origin)
			response.headers.set('Vary', 'Origin')
			response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
			response.headers.set(
				'Access-Control-Allow-Headers',
				'Authorization, Content-Type, Range, X-Local-Dev-Secret, X-Requested-With',
			)
			response.headers.set('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, ETag')
		}
		return response
	},
} satisfies ExportedHandler<Env>
