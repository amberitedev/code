import { allRowsRead, current, describe, invocation, meter } from './meter'
import type { Env } from '../src/common/types'
// Imported after `meter`, which wraps the bindings it takes as it loads.
import worker, { CoreLink, CoreSignIn, AccountHub, PushDesk } from '../src/index'
import { warmUp } from '../src/warm'

// The Worker only logs a warm-up that failed, so here it fails the tests.
await warmUp()

// The Worker as the API tests run it: every invocation, of the Worker or of a Durable Object,
// counts what it asks of Cloudflare and fails when that passes what the Free plan allows one
// invocation. A `db.batch` is one D1 query. Every count is a subrequest, as the limits page reads.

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

const MeteredAccountHub = metered(AccountHub)
const MeteredCoreLink = metered(CoreLink)
const MeteredCoreSignIn = metered(CoreSignIn)
const MeteredPushDesk = metered(PushDesk)
export {
	MeteredAccountHub as AccountHub,
	MeteredCoreLink as CoreLink,
	MeteredCoreSignIn as CoreSignIn,
	MeteredPushDesk as PushDesk,
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		if (new URL(request.url).pathname === '/rows-read') return Response.json(allRowsRead())
		const cost = { d1: 0, r2: 0, objects: 0 }
		// Answered with what it cost, which `worker.mjs` checks, so a failure names the request.
		const response = await current.run({ cost, owner: null }, () => worker.fetch(request, env, ctx))
		if (response.status === 101) return response
		const metered = new Response(response.body, response)
		metered.headers.set('x-cost', describe(cost))
		return metered
	},
} satisfies ExportedHandler<Env>
