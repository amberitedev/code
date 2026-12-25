import { env } from 'cloudflare:workers'
import * as NodeAsyncHooks from 'node:async_hooks'

import type { Env } from '../src/common/types'

// Counts what each invocation asks of Cloudflare. `metered.ts` imports this before the Worker,
// which takes its bindings from the global `env` as it loads.

const MAX_D1 = 50
const MAX_SUBREQUESTS = 50

type Cost = { d1: number; r2: number; objects: number }
type Invocation = { cost: Cost; owner: object | null }

export const current = new NodeAsyncHooks.AsyncLocalStorage<Invocation>()
const spend = (kind: keyof Cost) => {
	const invocation = current.getStore()
	if (invocation) invocation.cost[kind]++
}

let rowsRead = 0

/** Every row D1 has read, for every invocation so far. */
export const allRowsRead = () => rowsRead

/** Counts the rows `result`, or each one of a batch's, read. */
const countRows = async (result: Promise<D1Result | D1Result[]>) => {
	for (const { meta } of [await result].flat()) rowsRead += meta.rows_read
}

export const describe = ({ d1, r2, objects }: Cost) => `d1=${d1} r2=${r2} objects=${objects}`

function check(name: string, cost: Cost) {
	if (cost.d1 > MAX_D1 || cost.d1 + cost.r2 + cost.objects > MAX_SUBREQUESTS)
		throw new Error(`${name} passed the Free plan's limits: ${describe(cost)}`)
}

/**
 * Runs `run` as one invocation of `owner`, checked when it settles. A call `owner` makes on itself
 * is part of the invocation already running.
 */
export function invocation<A>(name: string, owner: object | null, cost: Cost, run: () => A): A {
	if (owner && current.getStore()?.owner === owner) return run()
	const result = current.run({ cost, owner }, run)
	if (!(result instanceof Promise)) {
		check(name, cost)
		return result
	}
	return result.then((value) => {
		check(name, cost)
		return value
	}) as A
}

/** Counts each call of `target`'s methods as `kind`, passing what each returns through `wrap`. */
function counted<T extends object>(
	target: T,
	kind: keyof Cost | null,
	wrap: (name: string, value: unknown) => unknown = (_, value) => value,
): T {
	return new Proxy(target, {
		get(object, key) {
			const value: unknown = Reflect.get(object, key, object)
			if (typeof value !== 'function') return value
			return (...args: unknown[]) => {
				if (kind) spend(kind)
				return wrap(String(key), Reflect.apply(value, object, args))
			}
		},
	})
}

const statement = (value: D1PreparedStatement): D1PreparedStatement =>
	counted(value, null, (name, result) => {
		if (name === 'bind') return statement(result as D1PreparedStatement)
		spend('d1')
		if (name === 'all' || name === 'run') void countRows(result as Promise<D1Result>)
		return result
	})

const database = (db: D1Database) =>
	counted(db, null, (name, value) => {
		if (name === 'prepare') return statement(value as D1PreparedStatement)
		if (name === 'batch' || name === 'exec') spend('d1')
		if (name === 'batch') void countRows(value as Promise<D1Result[]>)
		return value
	})

const namespace = <T extends DurableObjectNamespace>(objects: T) =>
	counted(objects, null, (name, value) =>
		name === 'get' || name === 'getByName' ? counted(value as object, 'objects') : value,
	)

export const meter = (env: Env): Env => ({
	...env,
	DB: database(env.DB),
	FILES: counted(env.FILES, 'r2'),
	ACCOUNT_HUB: namespace(env.ACCOUNT_HUB),
	CORE_LINK: namespace(env.CORE_LINK),
	CORE_SIGN_IN: namespace(env.CORE_SIGN_IN),
	PUSH_DESK: namespace(env.PUSH_DESK),
})

Object.assign(env, meter(env as Env))
