import { accounts, backend, cores, dev, sharing, social } from '@amberite/contracts/backend'
import * as contract from '@amberite/contracts/schema/backend'
import { AvatarRevision, IconUpload, UserRef } from '@amberite/contracts/schema/backend'
import type { Wire } from '@amberite/contracts/schema/endpoint'
import { ApiFailure, ERROR_STATUS, type ErrorCode } from '@amberite/contracts/schema/protocol'
import { Effect, Schema } from 'effect'
import { Headers } from 'effect/http'

import { globals, passkeys } from './accounts'
import { CurrentUser, accountFor, listedCoreFor, requireLocal, tokenOf } from './common/auth'
import { invalid, notFound, refuse } from './common/failure'
import { Bindings, Db } from './common/services'
import { linkCore } from './cores/link'
import { waitForSignIn } from './cores/sign-in'
import type { CallSite } from './common/sentry'
import { callRpc } from './rpc'
import { Served } from './served'
import { getIcon } from './sharing/shares'
import {
	getAvatar,
	listAllProjects,
	listFollowedProjects,
	listUserCollections,
	listUserOrganizations,
	listUserProjects,
} from './social'
import { friendsSocket } from './social/socket'

// The REST wire the Rust Cores, the Vue App, fixtures and scenarios still use, kept until each
// moves to the RPC endpoint. Each generated route runs its call through `callRpc`, so REST and RPC
// share every handler and credential check; only routes RPC cannot carry are answered here.

/** A body over this is refused unread unless the call allows more. */
const MAX_BODY = 64 * 1024
const MAX_BODIES: Record<string, number> = {
	ReportStorage: 2 * 1024 * 1024,
	CreateVersion: 4 * 1024 * 1024,
	CreateServerShareVersion: 4 * 1024 * 1024,
	SetIcon: 256 * 1024,
	SetServerShareIcon: 256 * 1024,
	ChangeAvatar: 512 * 1024,
}

const json = (value: unknown, status = 200) =>
	Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

/** A refusal as labrinth answers one. */
export const failureResponse = (
	{ code, description }: ApiFailure,
	status: number = ERROR_STATUS[code],
) => json({ error: code, description }, status)

/**
 * Where a REST route answers a code with another status than `ErrorCode::status()`. The sharing
 * client reads 401 on a share as access revoked; labrinth refuses friend requests with 400, which
 * upstream's pages match.
 */
const REST_STATUS: Partial<Record<ErrorCode, number>> = { not_member: 401 }
const LABRINTH_STATUS: Partial<Record<ErrorCode, number>> = { already_friends: 400 }

const noContent = () => new Response(null, { status: 204 })

type Params = Record<string, string>

const decodeWith =
	<A>(schema: Schema.Codec<A, unknown>) =>
	(value: unknown, what: string) =>
		Schema.decodeUnknownEffect(schema)(value).pipe(
			Effect.mapError((error) =>
				invalid(`Invalid ${what}: ${error.message.replace(/\s*\n\s*/g, ' ')}`),
			),
		)

const userRef = (raw: Params) => decodeWith(UserRef)(raw, 'path')

/** For routes only a signed-in account may call. */
const signedIn = <A, E, R>(request: Request, effect: Effect.Effect<A, E, R>) =>
	Effect.flatMap(accountFor(tokenOf(Headers.fromInput(request.headers))), (account) =>
		Effect.provideService(effect, CurrentUser, account),
	)

/** Routes outside RPC: sockets, images, and labrinth stubs that go with the Vue App. */
const plain: Record<
	keyof typeof contract.http | keyof typeof contract.labrinth,
	(request: Request, raw: Params) => Effect.Effect<Response, ApiFailure, Db | Bindings>
> = {
	CheckHealth: () =>
		Effect.flatMap(Db, (db) => Effect.as(db.first('SELECT 1 FROM users LIMIT 1'), noContent())),
	Keys: () => notFound(),
	WaitForSignIn: (request) => waitForSignIn(request, tokenOf(Headers.fromInput(request.headers))),
	LinkCore: linkCore,
	FriendsSocket: friendsSocket,
	GetIcon: (_, raw) => Effect.flatMap(decodeWith(IconUpload)(raw, 'path'), getIcon),
	GetAvatar: (_, raw) => Effect.flatMap(decodeWith(AvatarRevision)(raw, 'path'), getAvatar),
	GetGlobals: () => Effect.map(globals, (value) => json(value)),
	ListPasskeys: (request) =>
		signedIn(
			request,
			Effect.map(passkeys, (value) => json(value)),
		),
	ListUserProjects: (_, raw) =>
		userRef(raw).pipe(Effect.flatMap(listUserProjects), Effect.map(json)),
	ListUserOrganizations: (_, raw) =>
		userRef(raw).pipe(Effect.flatMap(listUserOrganizations), Effect.map(json)),
	ListUserCollections: (_, raw) =>
		userRef(raw).pipe(Effect.flatMap(listUserCollections), Effect.map(json)),
	ListFollowedProjects: (request, raw) =>
		signedIn(request, userRef(raw).pipe(Effect.flatMap(listFollowedProjects), Effect.map(json))),
	ListAllProjects: (request, raw) =>
		signedIn(request, userRef(raw).pipe(Effect.flatMap(listAllProjects), Effect.map(json))),
}

interface Route {
	tag: string
	labrinth: boolean
	method: string
	segments: string[]
	body: string
	response: string
}

const routesOf = (groups: object[], labrinth: boolean) =>
	groups.flatMap((group) =>
		Object.entries(group).map(
			([tag, { method, path, body, response }]: [string, Route & { path: string }]): Route => ({
				tag,
				labrinth,
				method,
				segments: path.split('/').slice(1),
				body,
				response,
			}),
		),
	)

// labrinth's routes answer under any of the `/v2`, `/v3` and `/_internal` prefixes upstream uses.
const ownRoutes = routesOf([backend, cores, dev, sharing], false)
const labrinthRoutes = routesOf([accounts, social], true)

/** The `{name}` segments of `template` filled from `path`, or null when the two do not match. */
function match(template: string[], path: string[]): Params | null {
	if (template.length !== path.length) return null
	const found: Params = {}
	for (const [index, segment] of template.entries()) {
		const name = segment.match(/^\{(\w+)\}$/)?.[1]
		if (!name) {
			if (segment !== path[index]) return null
			continue
		}
		let value: string
		try {
			value = decodeURIComponent(path[index] ?? '')
		} catch {
			return null
		}
		if (!value) return null
		found[name] = value
	}
	return found
}

const find = (routes: Route[], method: string, path: string) => {
	const segments = path.split('/').slice(1)
	for (const route of routes) {
		if (route.method !== method) continue
		const found = match(route.segments, segments)
		if (found) return { route, params: found }
	}
	return null
}

/** The whole body, or null once it passes `limit` bytes. */
export const readBytes = (request: Request, limit: number) =>
	Effect.gen(function* () {
		if (Number(request.headers.get('Content-Length')) > limit) return null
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

export const tooLarge = () =>
	json({ error: 'invalid_input', description: 'Request body too large' }, 413)

/**
 * The call's payload from the route's path params, query and body, decoded as the call's own. A
 * JSON body's fields join the payload unless the call takes it whole as `body`; raw bytes come as
 * `image`.
 */
const payloadOf = (request: Request, route: Route, raw: Params, bytes: Uint8Array) =>
	Effect.gen(function* () {
		// Payloads are plain data: decoding one needs no service.
		const schema = (Served.requests.get(route.tag)?.payloadSchema ?? Schema.Void) as Wire
		const fields: Record<string, Wire> =
			'fields' in schema ? (schema.fields as Record<string, Wire>) : {}
		const values: Record<string, unknown> = {}
		if (route.body === 'json') {
			const body = yield* Effect.try({
				try: (): unknown => JSON.parse(new TextDecoder().decode(bytes)),
				catch: () => invalid('Invalid JSON'),
			})
			if ('body' in fields) values.body = body
			else if (body && typeof body === 'object' && !Array.isArray(body)) Object.assign(values, body)
			else return yield* invalid('Expected a JSON object')
		}
		// Only routes without a JSON body take a query. Path params override the body, so the URL
		// names what a call acts on, and nothing overrides an upload. Path and query values arrive as
		// text, so `5` and `true` decode to what the call holds.
		const query = route.body === 'json' ? {} : Object.fromEntries(new URL(request.url).searchParams)
		for (const [key, value] of Object.entries({ ...query, ...raw })) {
			const field = fields[key]
			if (!field || (route.body === 'raw' && key === 'image')) continue
			values[key] = yield* decodeWith(Schema.toCodecStringTree(field))(value, key)
		}
		if (route.body === 'raw') values.image = bytes
		if (!Object.keys(fields).length && !Object.keys(values).length) return undefined
		return yield* decodeWith(schema)(values, 'body')
	})

/** The credential check of the group `tag` is in. */
const credentialOf = (
	tag: string,
	headers: Headers.Headers,
): Effect.Effect<void, ApiFailure, Db | Bindings> => {
	if (contract.AccountRpcs.requests.has(tag)) return Effect.asVoid(accountFor(tokenOf(headers)))
	if (contract.CoreRpcs.requests.has(tag)) return Effect.asVoid(listedCoreFor(tokenOf(headers)))
	if (contract.DevRpcs.requests.has(tag)) return requireLocal(headers)
	return Effect.void
}

/** The answer to a generated route, or null when no route has this method and path. */
export const serveRest = (request: Request) =>
	Effect.gen(function* () {
		const url = new URL(request.url)
		const site: CallSite = { method: request.method, url: url.origin + url.pathname }
		const labrinthPath =
			url.pathname
				.replace(/^\/v[23](?=\/)/, '')
				.replace(/^\/_internal(?=\/)/, '')
				.replace(/\/$/, '') || '/'
		const found =
			find(ownRoutes, request.method, url.pathname) ??
			find(labrinthRoutes, request.method, labrinthPath)
		if (!found) {
			// No sign-in falls through to another handler.
			if (labrinthPath.startsWith('/auth/'))
				return yield* refuse(
					'unsupported',
					'This authentication method has not been configured on this backend',
				)
			return null
		}
		const { route, params: raw } = found
		return yield* answerRoute(request, site, route, raw).pipe(
			Effect.catchTag('ApiFailure', (failure) =>
				Effect.succeed(
					failureResponse(
						failure,
						(route.labrinth ? LABRINTH_STATUS : REST_STATUS)[failure.code] ??
							ERROR_STATUS[failure.code],
					),
				),
			),
		)
	}).pipe(Effect.catchTag('ApiFailure', (failure) => Effect.succeed(failureResponse(failure))))

const answerRoute = (request: Request, site: CallSite, route: Route, raw: Params) =>
	Effect.gen(function* () {
		if (route.tag in plain) return yield* plain[route.tag as keyof typeof plain](request, raw)

		const bytes =
			route.body === 'empty'
				? new Uint8Array()
				: yield* readBytes(request, MAX_BODIES[route.tag] ?? MAX_BODY)
		if (!bytes) return tooLarge()
		const headers = Headers.fromInput(request.headers)
		// A caller without the credential is told that first, not what is wrong with its body. The
		// call checks the credential again; only a body that fails pays for this.
		const payload = yield* payloadOf(request, route, raw, bytes).pipe(
			Effect.tapError(() => credentialOf(route.tag, headers)),
		)
		const answer = yield* callRpc(site, route.tag, payload, request.headers).pipe(
			Effect.catch((error) =>
				error instanceof ApiFailure ? Effect.fail(error) : Effect.die(error),
			),
		)
		return route.response === 'empty' ? noContent() : json(answer)
	})
