import type { Manifest, ModLoader } from '@amberite/contracts/engine'
import type { GameVersion } from '@amberite/contracts/modrinth'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'

/** The loaders of an instance, as Modrinth's instance settings list them. */
export const newInstanceLoaders = [
	'vanilla',
	'fabric',
	'forge',
	'neoforge',
	'quilt',
] as const satisfies ReadonlyArray<ModLoader>

/** The same loaders, as Modrinth's creation flow lists them. */
export const creationLoaders = [
	'vanilla',
	'fabric',
	'neoforge',
	'forge',
	'quilt',
] as const satisfies ReadonlyArray<ModLoader>

/** And as Modrinth lists them for a project that an instance is made for. */
export const projectLoaders = [
	'vanilla',
	'fabric',
	'quilt',
	'neoforge',
	'forge',
] as const satisfies ReadonlyArray<ModLoader>

/** The loaders a server can have, as the old server settings list them. */
export const serverLoaders = [
	'vanilla',
	'fabric',
	'neoforge',
	'forge',
	'quilt',
	'paper',
] as const satisfies ReadonlyArray<ModLoader>

/** How a loader's version reads in a list: Paper numbers its builds. */
export const loaderVersionLabel = (loader: ModLoader, id: string) =>
	loader === 'paper' ? `Build ${id}` : id

/**
 * The game versions to offer, newest first: Modrinth's, releases only unless `snapshots`, and with
 * a loader only those its manifest has a version for. `undefined` while the manifest loads.
 */
export const offeredGameVersions = (
	gameVersions: ReadonlyArray<Pick<GameVersion, 'version' | 'versionType'>>,
	loaderVersions: ReadonlySet<string> | 'any' | undefined,
	snapshots: boolean,
) =>
	loaderVersions === undefined
		? undefined
		: gameVersions
				.filter((version) => snapshots || version.versionType === 'release')
				.filter((version) => loaderVersions === 'any' || loaderVersions.has(version.version))
				.map((version) => version.version)

/**
 * What a new instance is called when the user names it nothing: "Fabric 1.21.1", with a number
 * after it when an instance has that name already.
 */
export const defaultInstanceName = (
	loader: ModLoader,
	gameVersion: string,
	taken: ReadonlyArray<string>,
) => {
	const name = `${formatLoaderLabel(loader)} ${gameVersion}`
	if (!taken.includes(name)) return name
	let counter = 1
	while (taken.includes(`${name} (${counter})`)) counter++
	return `${name} (${counter})`
}

/** A manifest entry for every game version at once names it by this placeholder. */
const ANY_GAME_VERSION = '${modrinth.gameVersion}'

/** The loader's versions for the game version, as the engine reads its manifest. */
export const loaderVersionsFor = (manifest: Manifest, gameVersion: string) => {
	const entry = manifest.gameVersions.find(
		(version) => version.id.replace(ANY_GAME_VERSION, gameVersion) === gameVersion,
	)
	if (entry === undefined) return []
	return entry.versionGroup === undefined
		? entry.loaders
		: (manifest.versionGroups?.find((group) => group.id === entry.versionGroup)?.loaders ?? [])
}
