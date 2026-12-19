/** A loader a hosted server reports (Archon's `Loader`), or Bukkit. */
export type ServerLoader =
	| 'Forge'
	| 'NeoForge'
	| 'Fabric'
	| 'Quilt'
	| 'Purpur'
	| 'Spigot'
	| 'Vanilla'
	| 'Paper'
	| 'Bukkit'

export const loaderDisplayNames: Record<string, string> = {
	fabric: 'Fabric',
	neoforge: 'NeoForge',
	neo_forge: 'NeoForge',
	forge: 'Forge',
	quilt: 'Quilt',
	paper: 'Paper',
	spigot: 'Spigot',
	purpur: 'Purpur',
	bukkit: 'Bukkit',
	vanilla: 'Vanilla',
}

export const formatLoaderLabel = (item: string) =>
	loaderDisplayNames[item] ?? item.charAt(0).toUpperCase() + item.slice(1)

export type ServerPlatform = {
	loader: string | null
	gameVersion: string | null
}

/** What a server runs: its installed content while that is installing, else the server's own. */
export function resolveServerPlatform(
	server: { readonly loader: string | null; readonly mc_version: string | null } | null | undefined,
	content:
		| {
				readonly modloader: string | null
				readonly game_version: string | null
				readonly installing?: 'loader' | 'modpack' | undefined
		  }
		| null
		| undefined,
): ServerPlatform {
	const contentLoader = content?.modloader ? formatLoaderLabel(content.modloader) : null
	if (content?.installing && contentLoader) {
		return { loader: contentLoader, gameVersion: content.game_version }
	}
	return {
		loader: server?.loader ?? contentLoader,
		gameVersion: server?.mc_version ?? content?.game_version ?? null,
	}
}
