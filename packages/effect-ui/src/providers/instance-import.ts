import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export interface ImportableLauncher {
	readonly name: string
	readonly path: string
	readonly instances: ReadonlyArray<string>
}

export interface InstanceImportSelection {
	readonly launcher: string
	readonly path: string
	readonly instanceNames: ReadonlyArray<string>
}

export interface InstanceImportProvider {
	/** Returns launchers with instances already populated (one round trip on mount). */
	readonly getDetectedLaunchers: Effect.Effect<ReadonlyArray<ImportableLauncher>, ApiCallError>
	/** Only needed for manually-added launcher paths. */
	readonly getImportableInstances: (
		launcherName: string,
		path: string,
	) => Effect.Effect<ReadonlyArray<string>, ApiCallError>
	/** Perform the actual import. */
	readonly importInstances: (
		selections: ReadonlyArray<InstanceImportSelection>,
	) => Effect.Effect<void, ApiCallError>
	/** Open a directory picker (platform-specific). */
	readonly selectDirectory: Effect.Effect<string | null, ApiCallError>
}

/** Imports instances from third-party launchers (`provideInstanceImport` / `injectInstanceImport`). */
export class InstanceImport extends Context.Service<InstanceImport, InstanceImportProvider>()(
	'ui/InstanceImport',
) {}
