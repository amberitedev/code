import type { ModrinthUser } from '@amberite/contracts/engine'
import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'

import {
	getSharedInstanceManagerId,
	isOwnedByOthers,
	isUninstalledSharedInstance,
	type LibraryInstance,
	type SharedInstanceOwner,
} from '../library-instance.ts'

/**
 * The args of `SharedInstanceOwners`: the sorted managers of the instances others share with the
 * account, or undefined (disabled) when there are none. The old query kept the previous owners while
 * new ones load, so the entry takes no `dropPrevious`.
 */
export const sharedInstanceOwnersArgs = (instances: ReadonlyArray<LibraryInstance>) => {
	const ownerIds = [
		...new Set(
			instances.flatMap((instance) => {
				const managerId = isOwnedByOthers(instance) ? getSharedInstanceManagerId(instance) : null
				return managerId ? [managerId] : []
			}),
		),
	].sort()
	return ownerIds.length > 0 ? { ownerIds } : undefined
}

/**
 * Who shares an instance with the account: the server it came through, or the user who manages
 * it once `owners` (the `SharedInstanceOwners` answer) has them. `fileUrl` is `Local.fileUrl`, for
 * a server icon kept on this computer.
 */
export function sharedInstanceOwner(
	instance: LibraryInstance,
	owners: ReadonlyArray<ModrinthUser>,
	fileUrl: (path: string) => string,
): SharedInstanceOwner | null {
	if (!isOwnedByOthers(instance)) return null

	if (!isUninstalledSharedInstance(instance) && instance.shared_instance?.server_manager_name) {
		return {
			type: 'server',
			name: instance.shared_instance.server_manager_name,
			avatarUrl:
				instanceIconUrl(instance.shared_instance.server_manager_icon_url, fileUrl) ??
				MinecraftServerIcon,
		}
	}

	const managerId = getSharedInstanceManagerId(instance)
	const owner = managerId ? owners.find((user) => user.id === managerId) : undefined
	return owner ? { type: 'user', name: owner.username, avatarUrl: owner.avatar_url ?? null } : null
}

/** helpers/instance.ts `getInstanceIconUrl` for a view, which holds `Local.fileUrl` already. */
export const instanceIconUrl = (
	iconPath: string | null | undefined,
	fileUrl: (path: string) => string,
) => {
	if (!iconPath) return null
	if (iconPath.startsWith('http://') || iconPath.startsWith('https://')) return iconPath
	return fileUrl(iconPath)
}
