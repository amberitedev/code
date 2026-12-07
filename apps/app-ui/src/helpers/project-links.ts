/** A URL's search as vue-router's `route.query` held it: a repeated key holds a list. */
export type SearchQuery = Record<string, string | null | ReadonlyArray<string | null>>

const MODRINTH_HOSTNAMES = new Set(['modrinth.com', 'www.modrinth.com'])

const SUPPORTED_PROJECT_TYPES = new Set([
	'mod',
	'modpack',
	'resourcepack',
	'datapack',
	'plugin',
	'shader',
	'server',
	'project',
])

export function parseModrinthLink(
	href: string,
): { slug: string; pathSuffix: string; url: URL } | null {
	let url: URL
	try {
		url = new URL(href)
	} catch {
		return null
	}

	if (!MODRINTH_HOSTNAMES.has(url.hostname.toLowerCase())) {
		return null
	}

	const segments = url.pathname.split('/').filter((p) => p.length > 0)
	const [type, slug, ...rest] = segments
	if (!type || !slug || !SUPPORTED_PROJECT_TYPES.has(type.toLowerCase())) {
		return null
	}

	const pathSuffix = toValidAppSubpath(rest)
	if (pathSuffix === null) {
		return null
	}

	return { slug, pathSuffix, url }
}

const SUPPORTED_SUBPATHS = ['versions', 'gallery']

function toValidAppSubpath(rest: string[]): string | null {
	const [first, second] = rest
	if (first === undefined) {
		return ''
	}

	const subroute = first.toLowerCase()
	if (rest.length === 1 && SUPPORTED_SUBPATHS.includes(subroute)) {
		return `/${subroute}`
	}

	if (rest.length === 2 && subroute === 'version') {
		return `/version/${second}`
	}

	return null
}

export function mergeUrlQuery(routeQuery: SearchQuery, linkUrl: URL): SearchQuery {
	const newQuery: SearchQuery = { ...routeQuery }
	for (const key of new Set(linkUrl.searchParams.keys())) {
		const values = linkUrl.searchParams.getAll(key)
		newQuery[key] = values.length === 1 && values[0] !== undefined ? values[0] : values
	}
	return newQuery
}
