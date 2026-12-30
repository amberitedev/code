/**
 * Loader versions. Modrinth's own shapes are in `../modrinth`; screens call Modrinth itself,
 * through `@amberite/client-runtime/modrinth`.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError } from './shared'

export const LoaderVersion = Schema.Struct({
	id: Schema.String,
	/** The profile to download for this version. */
	url: Schema.String,
	stable: Schema.Boolean,
})
export type LoaderVersion = typeof LoaderVersion.Type

export const GameVersion = Schema.Struct({
	id: Schema.String,
	stable: Schema.Boolean,
	/** The `VersionGroup` that lists this version's loaders, in place of `loaders`. */
	versionGroup: Schema.optionalKey(Schema.String),
	loaders: Schema.Array(LoaderVersion),
})
export type GameVersion = typeof GameVersion.Type

/** Loader versions that several game versions share. */
export const VersionGroup = Schema.Struct({
	id: Schema.String,
	loaders: Schema.Array(LoaderVersion),
})
export type VersionGroup = typeof VersionGroup.Type

export const Manifest = Schema.Struct({
	gameVersions: Schema.Array(GameVersion),
	versionGroups: Schema.optionalKey(Schema.Array(VersionGroup)),
})
export type Manifest = typeof Manifest.Type

export const ModrinthRpcs = RpcGroup.make(
	/** The versions of a mod loader for each game version. */
	Rpc.make('GetLoaderManifest', {
		payload: { loader: Schema.String },
		success: Manifest,
		error: EngineError,
	}),
)
