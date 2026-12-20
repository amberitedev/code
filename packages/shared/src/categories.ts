const SERVER_HEADER_ORDER = [
	'minecraft_server_features',
	'minecraft_server_gameplay',
	'minecraft_server_meta',
	'minecraft_server_community',
]

const PERFORMANCE_IMPACT_ORDER = ['potato', 'low', 'medium', 'high', 'screenshot']

/**
 * Categories in Modrinth's order: headers A to Z (server headers in their own order), then each
 * header's categories by `label`, except Pokémon first and performance impact from Potato to High.
 */
export const sortedCategories = <C extends { readonly name: string; readonly header: string }>(
	categories: ReadonlyArray<C>,
	label: (name: string) => string,
	locale?: string,
): Array<C> =>
	[...categories].sort((a, b) => {
		if (a.header !== b.header) {
			const aServer = SERVER_HEADER_ORDER.indexOf(a.header)
			const bServer = SERVER_HEADER_ORDER.indexOf(b.header)
			return aServer !== -1 && bServer !== -1 ? aServer - bServer : a.header.localeCompare(b.header)
		}
		if (a.header === 'performance impact') {
			return PERFORMANCE_IMPACT_ORDER.indexOf(a.name) - PERFORMANCE_IMPACT_ORDER.indexOf(b.name)
		}
		return (
			Number(b.name === 'pokemon') - Number(a.name === 'pokemon') ||
			label(a.name).localeCompare(label(b.name), locale, { numeric: true })
		)
	})
