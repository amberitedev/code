/**
 * Loader versions. Modrinth's own shapes are in `../modrinth`; screens call Modrinth itself,
 * through `@amberite/client-runtime/modrinth`.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Manifest } from '@minecraft/meta-manifest'
import { EngineError } from './shared'

export const ModrinthRpcs = RpcGroup.make(
	/** The versions of a mod loader for each game version. */
	Rpc.make('GetLoaderManifest', {
		payload: { loader: Schema.String },
		success: Manifest,
		error: EngineError,
	}),
)
