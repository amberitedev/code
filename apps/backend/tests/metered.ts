import * as NodeAsyncHooks from 'node:async_hooks'

import type { Env } from '../src/common/types'
import worker, { CoreLink, CoreSignIn, FriendsHub } from '../src/index'

// The Worker as the API tests run it: every invocation, of the Worker or of a Durable Object,
// counts what it asks of Cloudflare and fails when that passes what the Free plan allows one
// invocation. A `db.batch` is one D1 query. Every count is a subrequest, as the limits page reads.

const MAX_D1 = 50
const MAX_SUBREQUESTS = 50

type Cost = { d1: number; r2: number; objects: number }
type Invocation = { cost: Cost; owner: object | null }

const current = new NodeAsyncHooks.AsyncLocalStorage<Invocation>()
const spend = (kind: keyof Cost) => {
	const invocation = current.getStore()
	if (invocation) invocation.cost[kind]++
}

const describe = ({ d1, r2, objects }: Cost) => `d1=${d1} r2=${r2} objects=${objects}`

function check(name: string, cost: Cost) {
	if (cost.d1 > MAX_D1 || cost.d1 + cost.r2 + cost.objects > MAX_SUBREQUESTS)
		throw new Error(`${name} passed the Free plan's limits: ${describe(cost)}`)
}

/**
 * Runs `run` as one invocation of `owner`, checked when it settles. A call `owner` makes on itself
 * is part of the invocation already running.
 */
function invocation<A>(name: string, owner: object | null, cost: Cost, run: () => A): A {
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
		return result
	})

const database = (db: D1Database) =>
	counted(db, null, (name, value) => {
		if (name === 'prepare') return statement(value as D1PreparedStatement)
		if (name === 'batch' || name === 'exec') spend('d1')
		return value
	})

const namespace = <T extends DurableObjectNamespace>(objects: T) =>
	counted(objects, null, (name, value) =>
		name === 'get' || name === 'getByName' ? counted(value as object, 'objects') : value,
	)

const meter = (env: Env): Env => ({
	...env,
	DB: database(env.DB),
	FILES: counted(env.FILES, 'r2'),
	FRIENDS: namespace(env.FRIENDS),
	CORE_LINK: namespace(env.CORE_LINK),
	CORE_SIGN_IN: namespace(env.CORE_SIGN_IN),
})

type ObjectClass = new (ctx: DurableObjectState, env: Env) => object

/** `Base` against bindings that count, with each call into it an invocation of its own. */
function metered(Base: ObjectClass): ObjectClass {
	for (const key of Object.getOwnPropertyNames(Base.prototype)) {
		const method: unknown = Reflect.get(Base.prototype, key)
		if (key === 'constructor' || typeof method !== 'function') continue
		Reflect.set(Base.prototype, key, function (this: object, ...args: unknown[]) {
			const cost = { d1: 0, r2: 0, objects: 0 }
			return invocation(`${Base.name}.${key}`, this, cost, () => Reflect.apply(method, this, args))
		})
	}
	return class extends Base {
		constructor(ctx: DurableObjectState, env: Env) {
			super(ctx, meter(env))
		}
	}
}

const MeteredFriendsHub = metered(FriendsHub)
const MeteredCoreLink = metered(CoreLink)
const MeteredCoreSignIn = metered(CoreSignIn)
export {
	MeteredFriendsHub as FriendsHub,
	MeteredCoreLink as CoreLink,
	MeteredCoreSignIn as CoreSignIn,
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const cost = { d1: 0, r2: 0, objects: 0 }
		// Answered with what it cost, which `worker.mjs` checks, so a failure names the request.
		const response = await current.run({ cost, owner: null }, () =>
			worker.fetch(request, meter(env), ctx),
		)
		if (response.status === 101) return response
		const metered = new Response(response.body, response)
		metered.headers.set('x-cost', describe(cost))
		return metered
	},
} satisfies ExportedHandler<Env>
