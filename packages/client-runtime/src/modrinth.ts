import {
	ModrinthApi,
	Project,
	ProjectNotFound,
	type TeamMember,
	type Version,
	VersionNotFound,
} from '@amberite/contracts/modrinth'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Request from 'effect/Request'
import * as RequestResolver from 'effect/RequestResolver'
import * as Schema from 'effect/Schema'
import * as Schedule from 'effect/Schedule'
import { HttpClient, HttpClientError, HttpClientRequest } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { Persistable, Persistence, RateLimiter } from 'effect/persistence'

const BROKE = 'Modrinth ran into a problem. Try again in a moment.'

/** A call that Modrinth did not answer, or answered with an error, as a sentence for the user. */
class ModrinthFailed extends HttpClientError.HttpClientError {
	override get message(): string {
		return this.response === undefined
			? 'Could not reach Modrinth. Check your connection and try again.'
			: BROKE
	}
}

/** An answer of Modrinth's that is not what its docs say, as a sentence for the user. */
class ModrinthUnreadable extends Schema.SchemaError {
	override get message(): string {
		return BROKE
	}
}

const explained = <A, E, R>(call: Effect.Effect<A, E, R>) =>
	Effect.mapError(call, (error) =>
		error instanceof HttpClientError.HttpClientError
			? new ModrinthFailed({ reason: error.reason })
			: error,
	)

const readable = <A, E, R>(answer: Effect.Effect<A, E, R>) =>
	Effect.mapError(explained(answer), (error) =>
		Schema.isSchemaError(error) ? new ModrinthUnreadable(error.issue) : error,
	)

interface GetProject extends Request.Request<
	Project,
	ProjectNotFound | HttpClientError.HttpClientError | Schema.SchemaError
> {
	readonly _tag: 'GetProject'
	/** An id or a slug. */
	readonly id: string
}
const GetProject = Request.tagged<GetProject>('GetProject')

interface GetVersion extends Request.Request<
	Version,
	VersionNotFound | HttpClientError.HttpClientError | Schema.SchemaError
> {
	readonly _tag: 'GetVersion'
	readonly id: string
}
const GetVersion = Request.tagged<GetVersion>('GetVersion')

interface GetTeam extends Request.Request<
	ReadonlyArray<TeamMember>,
	HttpClientError.HttpClientError | Schema.SchemaError
> {
	readonly _tag: 'GetTeam'
	readonly id: string
}
const GetTeam = Request.tagged<GetTeam>('GetTeam')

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
 * contract. `getProject`, `getVersion` and `getTeam` batch: lookups made in the same moment become
 * one `?ids=` call. Projects found and not found are kept for 5 minutes; network failures are not.
 */
export class Modrinth extends Context.Service<
	Modrinth,
	{
		readonly api: HttpApiClient.ForApi<typeof ModrinthApi>
		readonly getProject: (id: string) => Effect.Effect<Project, Request.Error<GetProject>>
		readonly getVersion: (id: string) => Effect.Effect<Version, Request.Error<GetVersion>>
		/** A team's members, empty for a team Modrinth does not know. */
		readonly getTeam: (
			id: string,
		) => Effect.Effect<ReadonlyArray<TeamMember>, Request.Error<GetTeam>>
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
					transformResponse: readable,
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
							HttpClient.transformResponse(explained),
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

				const versions = RequestResolver.make<GetVersion>(
					Effect.fn('Modrinth.getVersions')(function* (entries) {
						const found = yield* api.versions.getVersions({
							query: { ids: entries.map(({ request }) => request.id) },
						})
						for (const entry of entries) {
							const version = found.find(({ id }) => id === entry.request.id)
							entry.completeUnsafe(
								version === undefined ? Exit.fail(new VersionNotFound()) : Exit.succeed(version),
							)
						}
					}),
				)

				const teams = RequestResolver.make<GetTeam>(
					Effect.fn('Modrinth.getTeams')(function* (entries) {
						const found = yield* api.users.getTeamsV3({
							query: { ids: entries.map(({ request }) => request.id) },
						})
						for (const entry of entries)
							entry.completeUnsafe(
								Exit.succeed(
									found.find((members) => members[0]?.teamId === entry.request.id) ?? [],
								),
							)
					}),
				)

				return Modrinth.of({
					api,
					getProject: Effect.fn('Modrinth.getProject')((id: string) =>
						Effect.request(GetProject({ id }), projects),
					),
					getVersion: Effect.fn('Modrinth.getVersion')((id: string) =>
						Effect.request(GetVersion({ id }), versions),
					),
					getTeam: Effect.fn('Modrinth.getTeam')((id: string) =>
						Effect.request(GetTeam({ id }), teams),
					),
				})
			}),
		).pipe(Layer.provide(RateLimiter.layer), Layer.provide(RateLimiter.layerStoreMemory))
}
