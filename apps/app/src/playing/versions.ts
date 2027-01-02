import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import * as Schema from 'effect/Schema'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Query } from 'effect/ui'

import { loaderVersionsFor } from './newInstance.ts'

/** Why there are no versions of `name`, for the user. The log has what Modrinth, PaperMC or the engine said. */
const unread = (name: string) => (error: unknown) =>
	Effect.andThen(
		Effect.logWarning(`Could not read the versions of ${name}`, error),
		Effect.fail(
			`Could not load the ${name} versions. Check your connection. Amberite keeps trying.`,
		),
	)

/** A list that did not load is read again while a page shows it. */
const readAgain = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
	AsyncResult.isFailure(result) ? ('15 seconds' as const) : undefined

/** Modrinth's Minecraft versions, newest first. */
export class GameVersions extends Query.Service<GameVersions>()('playing/GameVersions', {
	success: Schema.Array(
		Schema.Struct({
			version: Schema.String,
			versionType: Schema.String,
			date: Schema.DateTimeUtc,
		}),
	),
	error: Schema.String,
	staleTime: '1 hour',
	refetchInterval: readAgain,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) => () =>
				modrinth.api.tags.getGameVersions().pipe(Effect.catch(unread('Minecraft'))),
		),
	)
}

const PAPER = 'https://fill.papermc.io/v3/projects/paper'

const PaperProject = Schema.Struct({
	versions: Schema.Record(Schema.String, Schema.Array(Schema.String)),
})

const PaperBuild = Schema.Struct({ id: Schema.Number, channel: Schema.String })

const PaperChannel = Schema.Literals(['ALPHA', 'BETA'])
const isPaperChannel = Schema.is(PaperChannel)

/** The game versions the loader has a version for. Paper is PaperMC's, not in the engine's manifests. */
export class LoaderGameVersions extends Query.Service<LoaderGameVersions>()(
	'playing/LoaderGameVersions',
	{
		args: { loader: Schema.String },
		success: Schema.Array(Schema.String),
		error: Schema.String,
		staleTime: '1 hour',
		refetchInterval: readAgain,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const http = yield* HttpClient.HttpClient
			return ({ loader }) =>
				loader === 'paper'
					? http.get(PAPER).pipe(
							Effect.flatMap(HttpClientResponse.schemaBodyJson(PaperProject)),
							Effect.map(({ versions }) => Object.values(versions).flat()),
							Effect.catch(unread(formatLoaderLabel(loader))),
						)
					: engine.GetLoaderManifest({ loader }).pipe(
							Effect.map((manifest) => manifest.gameVersions.map((version) => version.id)),
							Effect.catch(unread(formatLoaderLabel(loader))),
						)
		}),
	)
}

/** The loader's versions for one game version, newest first. */
export class LoaderVersions extends Query.Service<LoaderVersions>()('playing/LoaderVersions', {
	args: { loader: Schema.String, gameVersion: Schema.String },
	success: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			stable: Schema.Boolean,
			/** How a Paper build that is not stable is marked. */
			channel: Schema.optional(PaperChannel),
		}),
	),
	error: Schema.String,
	staleTime: '1 hour',
	refetchInterval: readAgain,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const http = yield* HttpClient.HttpClient
			return ({ loader, gameVersion }) =>
				loader === 'paper'
					? http.get(`${PAPER}/versions/${encodeURIComponent(gameVersion)}/builds`).pipe(
							Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(PaperBuild))),
							Effect.map((builds) =>
								builds
									.toSorted((a, b) => b.id - a.id)
									.map(({ id, channel }) => ({
										id: String(id),
										stable: channel === 'STABLE',
										...(isPaperChannel(channel) ? { channel } : {}),
									})),
							),
							Effect.catch(unread(formatLoaderLabel(loader))),
						)
					: engine.GetLoaderManifest({ loader }).pipe(
							Effect.map((manifest) => loaderVersionsFor(manifest, gameVersion)),
							Effect.catch(unread(formatLoaderLabel(loader))),
						)
		}),
	)
}

/** Mojang has no server for older versions. */
const FIRST_SERVER = DateTime.makeUnsafe('2012-04-04T00:00:00Z')

/** The game versions a server can run. */
export const serverGameVersions = <V extends { readonly date: DateTime.DateTime }>(
	versions: ReadonlyArray<V>,
) => versions.filter(({ date }) => DateTime.isGreaterThanOrEqualTo(date, FIRST_SERVER))
