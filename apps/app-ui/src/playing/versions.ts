import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Query } from 'effect/ui'

import { loaderVersionsFor } from './newInstance.ts'

/** Modrinth's Minecraft versions, newest first. */
export class GameVersions extends Query.Service<GameVersions>()('playing/GameVersions', {
	success: Schema.Array(Schema.Struct({ version: Schema.String, versionType: Schema.String })),
	staleTime: '1 hour',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) => () => modrinth.api.tags.getGameVersions().pipe(Effect.orDie),
		),
	)
}

/** The game versions the loader has a version for. */
export class LoaderGameVersions extends Query.Service<LoaderGameVersions>()(
	'playing/LoaderGameVersions',
	{
		args: { loader: Schema.String },
		success: Schema.Array(Schema.String),
		staleTime: '1 hour',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ loader }) =>
					engine.GetLoaderManifest({ loader }).pipe(
						Effect.map((manifest) => manifest.gameVersions.map((version) => version.id)),
						Effect.orDie,
					),
		),
	)
}

/** The loader's versions for one game version, newest first. */
export class LoaderVersions extends Query.Service<LoaderVersions>()('playing/LoaderVersions', {
	args: { loader: Schema.String, gameVersion: Schema.String },
	success: Schema.Array(Schema.Struct({ id: Schema.String, stable: Schema.Boolean })),
	staleTime: '1 hour',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ loader, gameVersion }) =>
					engine.GetLoaderManifest({ loader }).pipe(
						Effect.map((manifest) => loaderVersionsFor(manifest, gameVersion)),
						Effect.orDie,
					),
		),
	)
}
