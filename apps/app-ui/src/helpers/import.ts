import { launcherImport } from '@amberite/contracts/app'
import type { ImportLauncherType } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

// Imports instances from other launchers. For each launcher type there is a guess of its default
// folder and a list of the instances in a folder. The folder is the launcher's data directory,
// except MultiMC's (wherever the app is) and Curseforge's (its data directory's `minecraft`).

/** The instances in `basePath`, such as `["Instance 1", "Instance 2"]`. */
export const get_importable_instances = (launcherType: ImportLauncherType, basePath: string) =>
	Local.use((local) =>
		local.call(launcherImport.listImportableInstances, {
			query: { launcher_type: launcherType, base_path: basePath },
		}),
	)

// PORT: helpers/install.ts `install_import_instance` (A2), which this calls once it lands.
export const import_instance = (
	launcherType: ImportLauncherType,
	basePath: string,
	instanceFolder: string,
) =>
	Local.use((local) =>
		local.call(launcherImport.importInstance, {
			body: {
				launcher_type: launcherType,
				base_path: basePath,
				instance_folder: instanceFolder,
			},
		}),
	)

/** The launcher's default folder, or `null` when there is none. */
export const get_default_launcher_path = (launcherType: ImportLauncherType) =>
	Local.use((local) =>
		local.call(launcherImport.getDefaultLauncherPath, { query: { launcher_type: launcherType } }),
	)
