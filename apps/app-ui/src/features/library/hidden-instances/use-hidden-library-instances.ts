import type { LibraryInstance } from '../library-instance.ts'

/**
 * The hidden instances, for the settings list: each hidden id that names an installed instance
 * (`ListInstances`) or an uninstalled shared one (`uninstalledSharedInstances`), in hidden order.
 */
export function hiddenLibraryInstances(
	hiddenIds: ReadonlyArray<string>,
	instances: ReadonlyArray<LibraryInstance>,
): ReadonlyArray<LibraryInstance> {
	const instancesById = new Map(instances.map((instance) => [instance.id, instance]))
	return [...new Set(hiddenIds)].flatMap((instanceId) => {
		const instance = instancesById.get(instanceId)
		return instance ? [instance] : []
	})
}
