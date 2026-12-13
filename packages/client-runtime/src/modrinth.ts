import { ModrinthApi, Project, ProjectNotFound } from '@amberite/contracts/modrinth'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Request from 'effect/Request'
import * as RequestResolver from 'effect/RequestResolver'
import type * as Schema from 'effect/Schema'
import * as Schedule from 'effect/Schedule'
import { HttpClient, type HttpClientError, HttpClientRequest } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { Persistable, Persistence, RateLimiter } from 'effect/persistence'

interface GetProject extends Request.Request<
	Project,
	ProjectNotFound | HttpClientError.HttpClientError | Schema.SchemaError
> {
	readonly _tag: 'GetProject'
	/** An id or a slug. */
	readonly id: string
}
const GetProject = Request.tagged<GetProject>('GetProject')

/** What the cache keeps for a lookup: the project, or that there is none. */
class CachedProject extends Persistable.Class<{ payload: { readonly id: string } }>()(
	'GetProject',
	{
		// Modrinth matches ids and slugs without regard to case.
		primaryKey: ({ id }) => `GetProject:${id.toLowerCase()}`,
		success: Project,
		error: ProjectNotFound,
	},
) {}

/**
 * Modrinth's API, called straight from the page on desktop and web. `api` is every call in the
 * contract. `getProject` batches: lookups made in the same moment become one `projects?ids=` call.
 * Found and not-found answers are kept for 5 minutes; network failures are not.
 */
export class Modrinth extends Context.Service<
	Modrinth,
	{
		readonly api: HttpApiClient.ForApi<typeof ModrinthApi>
		readonly getProject: (id: string) => Effect.Effect<Project, Request.Error<GetProject>>
	}
>()('@amberite/client-runtime/modrinth') {
	/**
	 * Needs an `HttpClient` (the browser's `fetch`, on desktop as on the web) and a `Persistence`:
	 * `Persistence.layerMemory` on the web, `TauriPersistence.layerMemory` on desktop. `session` is
	 * the signed-in user's Modrinth token, if any: private and draft projects answer only their owners.
	 */
	static readonly layer = (options: {
		readonly userAgent: string
		readonly session?: Effect.Effect<string | undefined>
	}) =>
		Layer.effect(
			Modrinth,
			Effect.gen(function* () {
				const limiter = yield* RateLimiter.RateLimiter
				const api = yield* HttpApiClient.make(ModrinthApi, {
					baseUrl: 'https://api.modrinth.com',
					transformClient: (client) =>
						client.pipe(
							HttpClient.mapRequest(HttpClientRequest.setHeader('user-agent', options.userAgent)),
							HttpClient.mapRequestEffect((request) =>
								Effect.map(options.session ?? Effect.undefined, (session) =>
									session === undefined
										? request
										: HttpClientRequest.setHeader(request, 'authorization', session),
								),
							),
							// Each attempt; the limiter's waits and the retries' delays are outside it.
							HttpClient.timeout('30 seconds'),
							// Modrinth's documented 300 a minute, until its X-Ratelimit headers say otherwise.
							// 429s wait for the reset and go again.
							HttpClient.withRateLimiter({
								limiter,
								key: 'modrinth',
								limit: 300,
								window: '1 minute',
								failsWith: 'HttpClientError',
							}),
							HttpClient.retryTransient({ times: 3, schedule: Schedule.exponential('250 millis') }),
						),
				})

				const store = yield* (yield* Persistence.Persistence).make({
					storeId: 'modrinth',
					timeToLive: () => '5 minutes',
				})

				// Not `RequestResolver.persisted`: it only takes requests whose errors are
				// `PersistenceError | SchemaError`, so it can't cache `ProjectNotFound` and let
				// `HttpClientError` through. Switch if Effect loosens that. A broken cache counts as empty.
				const projects = RequestResolver.make<GetProject>(
					Effect.fn('Modrinth.getProjects')(function* (entries) {
						const keys = entries.map(({ request }) => new CachedProject({ id: request.id }))
						const cached = yield* store
							.getMany(keys)
							.pipe(Effect.orElseSucceed(() => keys.map(() => undefined)))
						const missing: Array<(typeof entries)[number]> = []
						entries.forEach((entry, i) => {
							const hit = cached[i]
							if (hit === undefined) missing.push(entry)
							else entry.completeUnsafe(hit)
						})
						if (missing.length === 0) return

						const found = yield* api.projects.getProjects({
							query: { ids: missing.map(({ request }) => request.id) },
						})
						const fresh = missing.map((entry) => {
							const wanted = entry.request.id.toLowerCase()
							const project = found.find(
								({ id, slug }) => id.toLowerCase() === wanted || slug?.toLowerCase() === wanted,
							)
							const exit =
								project === undefined ? Exit.fail(new ProjectNotFound()) : Exit.succeed(project)
							return [new CachedProject({ id: entry.request.id }), exit] as const
						})
						// Stored before answering, so whoever reads the store next, the host's Rust too, sees it.
						yield* Effect.ignore(store.setMany(fresh))
						missing.forEach((entry, i) => entry.completeUnsafe(fresh[i]![1]))
					}),
				)

				return Modrinth.of({
					api,
					getProject: Effect.fn('Modrinth.getProject')((id: string) =>
						Effect.request(GetProject({ id }), projects),
					),
				})
			}),
		).pipe(Layer.provide(RateLimiter.layer), Layer.provide(RateLimiter.layerStoreMemory))
}
