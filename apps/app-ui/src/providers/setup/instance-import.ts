import type { ImportLauncherType } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'
import { AtomRegistry } from 'effect/reactivity'

import {
	get_default_launcher_path,
	get_importable_instances,
	import_instance,
} from '../../helpers/import.ts'
import { open } from '../../platform/dialog.ts'
import { handleError } from '../app-notifications.ts'

const launcherNames = [
	'MultiMC',
	'GDLauncher',
	'ATLauncher',
	'Curseforge',
	'PrismLauncher',
] as const satisfies ReadonlyArray<ImportLauncherType>

export interface ImportableLauncher {
	readonly name: string
	readonly path: string
	readonly instances: ReadonlyArray<string>
}

/** The picker passes launcher names through as strings; an unknown one imports as `Unknown`. */
const launcherType = (name: string): ImportLauncherType =>
	launcherNames.find((launcher) => launcher === name) ?? 'Unknown'

/** Importing instances from other launchers, `setupInstanceImportProvider`. */
// PORT: provide as packages/effect-ui `InstanceImport` (UB04, `provideInstanceImport`) once it lands.
export const makeInstanceImport = Effect.gen(function* () {
	const local = yield* Local
	const registry = yield* AtomRegistry.AtomRegistry
	const withLocal = Effect.provideService(Local, local)

	const importableInstances = (launcherName: string, path: string) =>
		get_importable_instances(launcherType(launcherName), path).pipe(withLocal)

	return {
		/** Launchers found in their default places, with their instances. Failures skip a launcher. */
		getDetectedLaunchers: Effect.forEach(launcherNames, (name) =>
			Effect.gen(function* () {
				const path = yield* get_default_launcher_path(name)
				if (!path) return []
				const instances = yield* get_importable_instances(name, path)
				return instances.length > 0 ? [{ name, path, instances }] : []
			}).pipe(Effect.orElseSucceed((): Array<ImportableLauncher> => [])),
		).pipe(
			Effect.map((found) => found.flat()),
			withLocal,
		),
		getImportableInstances: importableInstances,
		importInstances: (
			selections: ReadonlyArray<{
				readonly launcher: string
				readonly path: string
				readonly instanceNames: ReadonlyArray<string>
			}>,
		) =>
			Effect.forEach(
				selections.flatMap((selection) =>
					selection.instanceNames.map((instanceName) => ({ ...selection, instanceName })),
				),
				({ launcher, path, instanceName }) =>
					import_instance(launcherType(launcher), path, instanceName).pipe(
						Effect.asVoid,
						Effect.catch((error) => handleError(registry, error)),
					),
				{ discard: true },
			).pipe(withLocal),
		selectDirectory: open({ multiple: false, directory: true }).pipe(withLocal),
	}
})
