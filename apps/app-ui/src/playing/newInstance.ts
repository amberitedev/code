import type { ModLoader } from '@amberite/contracts/engine'
import type { GameVersion } from '@amberite/contracts/modrinth'
import { formatLoaderLabel } from '@amberite/effect-ui/utils/loaders'

/** The loaders a new instance can have, as Modrinth's creation flow lists them. */
export const newInstanceLoaders = [
	'vanilla',
	'fabric',
	'forge',
	'neoforge',
	'quilt',
] as const satisfies ReadonlyArray<ModLoader>

/**
 * The game versions to offer, newest first: Modrinth's, releases only unless `snapshots`, and with
 * a loader only those its manifest has a version for. `undefined` while the manifest loads.
 */
export const offeredGameVersions = (
	gameVersions: ReadonlyArray<Pick<typeof GameVersion.Type, 'version' | 'versionType'>>,
	loaderVersions: ReadonlySet<string> | 'any' | undefined,
	snapshots: boolean,
) =>
	loaderVersions === undefined
		? undefined
		: gameVersions
				.filter((version) => snapshots || version.versionType === 'release')
				.filter((version) => loaderVersions === 'any' || loaderVersions.has(version.version))
				.map((version) => version.version)

/** What a new instance is called when the user names it nothing, as "Fabric 1.21.1". */
export const defaultInstanceName = (loader: ModLoader, gameVersion: string) =>
	loader === 'vanilla' ? gameVersion : `${formatLoaderLabel(loader)} ${gameVersion}`
