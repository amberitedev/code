// The backend on Cloudflare, built from `src/bindings.ts`. Deploy only: local dev and the API
// tests run the Worker without Alchemy. `pnpm run deploy:dev` deploys the `dev` stage, a copy
// with its own data for testing, and `pnpm run deploy` deploys `production`.

import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { adopt } from 'alchemy/AdoptPolicy'
import { retain } from 'alchemy/RemovalPolicy'
import * as Effect from 'effect/Effect'
import * as NodeURL from 'node:url'

import { buckets, databases, durableObjects, worker } from './src/bindings.ts'

/** What differs between the stages. Each one adopts the Worker, D1 and R2 wrangler made for it. */
const STAGES = {
	production: { suffix: '', assets: 'public', vars: { SENTRY_ENABLED: 'true' } },
	// Its own ticket keys, so production Cores never trust a ticket dev signed.
	dev: { suffix: '-dev', assets: 'public-dev', vars: {} },
} as const

const isStage = (stage: string): stage is keyof typeof STAGES => Object.hasOwn(STAGES, stage)

const fromHere = (path: string) => NodeURL.fileURLToPath(new URL(path, import.meta.url).href)

export default Alchemy.Stack(
	'AmberiteBackend',
	{ providers: Cloudflare.providers(), state: Cloudflare.state() },
	Effect.gen(function* () {
		const { stage } = yield* Alchemy.Stack
		if (!isStage(stage)) return yield* Effect.die(`No stage named ${stage}: use dev or production`)
		const { suffix, assets, vars } = STAGES[stage]

		const env: Cloudflare.WorkerBindingProps = { ...vars }
		for (const [binding, database] of Object.entries(databases)) {
			env[binding] = yield* Cloudflare.D1.Database(binding, {
				name: `amberite-${database.name}${suffix}`,
				migrations: fromHere(database.migrations),
			}).pipe(adopt(true), retain())
		}
		for (const [binding, name] of Object.entries(buckets)) {
			env[binding] = yield* Cloudflare.R2.Bucket(binding, {
				name: `amberite-${name}${suffix}`,
			}).pipe(adopt(true), retain())
		}
		for (const [binding, className] of Object.entries(durableObjects)) {
			env[binding] = Cloudflare.DurableObject(binding, { className })
		}

		const backend = yield* Cloudflare.Worker('Backend', {
			name: `amberite-backend${suffix}`,
			main: fromHere(worker.main),
			compatibility: { date: worker.compatibilityDate, flags: [...worker.compatibilityFlags] },
			assets: fromHere(assets),
			// Workers parse the whole script before an isolate's first request.
			build: { output: { minify: true } },
			workersDev: true,
			// Only what the backend logs itself, which is what went wrong, and not each request. Past
			// the free plan's daily limit Cloudflare drops logs and charges nothing.
			observability: {
				enabled: true,
				logs: { enabled: true, invocationLogs: false },
				traces: { enabled: false },
			},
			env,
		}).pipe(adopt(true))
		return { url: backend.url }
	}),
)
