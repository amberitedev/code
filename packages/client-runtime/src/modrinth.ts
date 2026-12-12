import { ModrinthApi, type Project, ProjectNotFound } from '@amberite/contracts/modrinth'
import {
	Context,
	Effect,
	Exit,
	Layer,
	Request,
	RequestResolver,
	type Schema,
	Schedule,
} from 'effect'
import { HttpClient, type HttpClientError, HttpClientRequest } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { RateLimiter } from 'effect/persistence'

interface GetProject extends Request.Request<
	Project,
	ProjectNotFound | HttpClientError.HttpClientError | Schema.SchemaError
> {
	readonly _tag: 'GetProject'
	/** An id or a slug. */
	readonly id: string
}
const GetProject = Request.tagged<GetProject>('GetProject')

/**
 * Modrinth's API, called straight from the page on desktop and web. `api` is every call in the
 * contract. `getProject` batches: lookups made in the same moment become one `projects?ids=` call.
 *
 * ```ts
 * const modrinth = yield* Modrinth
 * const [sodium, lithium] = yield* Effect.all(
 *   [modrinth.getProject('sodium'), modrinth.getProject('lithium')],
 *   { concurrency: 'unbounded' },
 * )
 * ```
 */
export class Modrinth extends Context.Service<
	Modrinth,
	{
		readonly api: HttpApiClient.ForApi<typeof ModrinthApi>
		readonly getProject: (id: string) => Effect.Effect<Project, Request.Error<GetProject>>
	}
>()('client-runtime/Modrinth') {
	/** Needs an `HttpClient`: the browser's `fetch`, on desktop as on the web. */
	static readonly layer = (options: { readonly userAgent: string }) =>
		Layer.effect(
			Modrinth,
			Effect.gen(function* () {
				const limiter = yield* RateLimiter.RateLimiter
				const api = yield* HttpApiClient.make(ModrinthApi, {
					baseUrl: 'https://api.modrinth.com',
					transformClient: (client) =>
						client.pipe(
							HttpClient.mapRequest(HttpClientRequest.setHeader('user-agent', options.userAgent)),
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

				// Caching goes here: `RequestResolver.persisted(projects, { storeId: 'modrinth',
				// timeToLive: () => '5 minutes' })`, once rsfx has a Persistence layer.
				const projects = RequestResolver.make<GetProject>((entries) =>
					api.projects
						.getProjects({ query: { ids: entries.map(({ request }) => request.id) } })
						.pipe(
							Effect.map((found) => {
								for (const entry of entries) {
									const wanted = entry.request.id.toLowerCase()
									const project = found.find(
										({ id, slug }) => id.toLowerCase() === wanted || slug?.toLowerCase() === wanted,
									)
									entry.completeUnsafe(
										project === undefined
											? Exit.fail(new ProjectNotFound())
											: Exit.succeed(project),
									)
								}
							}),
						),
				)

				return Modrinth.of({
					api,
					getProject: (id) => Effect.request(GetProject({ id }), projects),
				})
			}),
		).pipe(Layer.provide(RateLimiter.layer), Layer.provide(RateLimiter.layerStoreMemory))
}
