import { D1Client, layer as d1Layer } from '@effect/sql-d1/D1Client'
import { waitUntil } from 'cloudflare:workers'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Statement } from 'effect/sql'
import type { Row } from 'effect/sql/SqlConnection'

import { cryptoServices } from './crypto'
import type { Env } from './types'

/** The Worker's bindings and variables. */
export class Bindings extends Context.Service<Bindings, Env>()(
	'@amberite/backend/common/services/Bindings',
) {}

// What each request sets as it comes in. They are references rather than services, so the app and
// its RPC server are built once per isolate without them: a call's handler runs with its request's.

/** Keeps the request alive for work that finishes after the response, such as an error report. */
export const WaitUntil = Context.Reference<(promise: Promise<unknown>) => void>('WaitUntil', {
	defaultValue: () => waitUntil,
})

/** The backend's origin as the caller reached it, for links back to it. */
export const Origin = Context.Reference<string>('Origin', {
	defaultValue: () => {
		throw new Error('Origin is read outside a request')
	},
})

/**
 * The caller's IP, as Cloudflare set it on the HTTP request. Never read it from a call's headers:
 * an RPC call adds headers of its own to the request's, so a caller could choose them.
 */
export const CallerIp = Context.Reference<string | null>('CallerIp', { defaultValue: () => null })

/** What `request` sets of these. */
export const requestContext = (request: Request, waitUntil: (promise: Promise<unknown>) => void) =>
	Context.make(Origin, new URL(request.url).origin).pipe(
		Context.add(CallerIp, request.headers.get('cf-connecting-ip')),
		Context.add(WaitUntil, waitUntil),
	)

/** What a query interpolates: a bound value, or SQL text from `Statement.literal` or `sql`. */
type Argument = string | number | null | Statement.Fragment | Statement.Segment

// D1 through `D1Client`. A failed statement is a defect, answered as an internal error; the few
// callers that expect one run the client's statement themselves and catch its `SqlError`.

/** The rows a query answers. */
export const all = <A extends object = Row>(strings: TemplateStringsArray, ...args: Argument[]) =>
	Effect.flatMap(D1Client, (sql) => Effect.orDie(sql<A>(strings, ...args)))

/** The first row a query answers, or null. */
export const first = <A extends object = Row>(strings: TemplateStringsArray, ...args: Argument[]) =>
	Effect.map(all<A>(strings, ...args), (rows): A | null => rows[0] ?? null)

/** Runs a statement for what it writes. */
export const run = (strings: TemplateStringsArray, ...args: Argument[]) =>
	Effect.asVoid(all(strings, ...args))

/** The services that outlive a request: the bindings, D1 through them, and crypto. */
export const isolateServices = (env: Env) =>
	Layer.mergeAll(Layer.succeed(Bindings)(env), Layer.orDie(d1Layer({ db: env.DB })), cryptoServices)

/** The services every handler may use, for one request. */
export const requestServices = (env: Env, waitUntil: (promise: Promise<unknown>) => void) =>
	Layer.merge(isolateServices(env), Layer.succeed(WaitUntil)(waitUntil))

export type Services = Layer.Success<ReturnType<typeof requestServices>>
