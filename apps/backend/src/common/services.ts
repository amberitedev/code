import { Context, Effect } from 'effect'

import type { Env } from './types'

/** The Worker's bindings and variables. */
export class Bindings extends Context.Service<Bindings, Env>()('Bindings') {}

/** Keeps the request alive for work that finishes after the response, such as an error report. */
export class WaitUntil extends Context.Service<WaitUntil, (promise: Promise<unknown>) => void>()(
	'WaitUntil',
) {}

/** The backend's origin as the caller reached it, for links back to it. */
export class Origin extends Context.Service<Origin, string>()('Origin') {}

/**
 * The caller's IP, as Cloudflare set it on the HTTP request. Never read it from a call's headers:
 * an RPC call adds headers of its own to the request's, so a caller could choose them.
 */
export class CallerIp extends Context.Service<CallerIp, string | null>()('CallerIp') {}

type Param = string | number | boolean | null

/**
 * D1, with each statement's parameters bound in place. A failed statement is a defect, answered
 * as an internal error; the few callers that expect one catch it with `Effect.exit`.
 */
export class Db extends Context.Service<Db, ReturnType<typeof makeDb>>()('Db') {}

export function makeDb(db: D1Database) {
	const prepare = (sql: string, ...params: Param[]) =>
		params.length ? db.prepare(sql).bind(...params) : db.prepare(sql)
	return {
		/** For `batch`. */
		prepare,
		first: <Row = Record<string, unknown>>(sql: string, ...params: Param[]) =>
			Effect.promise(() => prepare(sql, ...params).first<Row>()),
		all: <Row = Record<string, unknown>>(sql: string, ...params: Param[]) =>
			Effect.promise(() => prepare(sql, ...params).all<Row>()).pipe(
				Effect.map((result) => result.results),
			),
		run: (sql: string, ...params: Param[]) =>
			Effect.promise(() => prepare(sql, ...params).run()).pipe(Effect.map((result) => result.meta)),
		/** Every statement in one transaction. */
		batch: <Row = Record<string, unknown>>(statements: D1PreparedStatement[]) =>
			Effect.promise(() => db.batch<Row>(statements)),
	}
}

/** The services of one request, which every handler may use. */
export type Services = Bindings | WaitUntil | Db

/** {@link Services} for one request. */
export const requestServices = (env: Env, waitUntil: (promise: Promise<unknown>) => void) =>
	Context.make(Bindings, env).pipe(
		Context.add(Db, makeDb(env.DB)),
		Context.add(WaitUntil, waitUntil),
	)
