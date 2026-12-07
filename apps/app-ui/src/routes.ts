import { Option, Schema } from 'effect'
import { Route } from 'effect/ui'

const id = { params: { id: Schema.String } }

/** Projects the old `/:projectType/:id` links named, now under `/project/:id`. */
const PROJECT_TYPES = new Set(['mod', 'plugin', 'datapack', 'resourcepack', 'shader', 'modpack'])

// The old `routes.js`, one variant per page. A layout's child pages are variants of their own,
// and the layout component is keyed by the parent's id, so switching tabs keeps its state.
const routes = Route.union(
	{
		Home: Route.make('/'),
		Servers: Route.make('/hosting/manage'),
		ServerManageOverview: Route.make('/hosting/manage/:id', id),
		ServerManagePlay: Route.make('/hosting/manage/:id/play', id),
		ServerManageContent: Route.make('/hosting/manage/:id/content', id),
		ServerManageFiles: Route.make('/hosting/manage/:id/files', id),
		ServerManageBackups: Route.make('/hosting/manage/:id/backups', id),
		ServerManageAccess: Route.make('/hosting/manage/:id/access', id),
		ServerManageHistory: Route.make('/hosting/manage/:id/history', id),
		Browse: Route.make('/browse/:projectType', { params: { projectType: Schema.String } }),
		Skins: Route.make('/skins'),
		Screenshots: Route.make('/screenshots'),
		// `/user/:user/:projectType?`: an optional param is two routes.
		User: Route.make('/user/:user', { params: { user: Schema.String } }),
		UserProjects: Route.make('/user/:user/:projectType', {
			params: { user: Schema.String, projectType: Schema.String },
		}),
		Description: Route.make('/project/:id', id),
		Versions: Route.make('/project/:id/versions', id),
		Version: Route.make('/project/:id/version/:version', {
			params: { id: Schema.String, version: Schema.String },
		}),
		Gallery: Route.make('/project/:id/gallery', id),
		InstanceContent: Route.make('/instance/:id', id),
		InstanceWorlds: Route.make('/instance/:id/worlds', id),
		InstanceShare: Route.make('/instance/:id/share', id),
		InstanceHistory: Route.make('/instance/:id/history', id),
		InstanceContentFilter: Route.make('/instance/:id/projects/:type', {
			params: { id: Schema.String, type: Schema.String },
		}),
		InstanceFiles: Route.make('/instance/:id/files', id),
		InstanceScreenshots: Route.make('/instance/:id/screenshots', id),
		InstanceLogs: Route.make('/instance/:id/logs', id),
		NotFound: Route.make('/*'),
	},
	// The old site's project links: `/mod/:id/versions` is `/project/:id/versions`.
	Route.redirect('/:projectType/:id', ({ projectType, id }) =>
		project(projectType, `${projectType}/${id}`, { _tag: 'Description', params: { id } }),
	),
	Route.redirect('/:projectType/:id/versions', ({ projectType, id }) =>
		project(projectType, `${projectType}/${id}/versions`, { _tag: 'Versions', params: { id } }),
	),
	Route.redirect('/:projectType/:id/version/:version', ({ projectType, id, version }) =>
		project(projectType, `${projectType}/${id}/version/${version}`, {
			_tag: 'Version',
			params: { id, version },
		}),
	),
	Route.redirect('/:projectType/:id/gallery', ({ projectType, id }) =>
		project(projectType, `${projectType}/${id}/gallery`, { _tag: 'Gallery', params: { id } }),
	),
)

/** Where an old project link goes: its page for a project type, else not found. */
function project<const T extends { readonly _tag: string; readonly params: object }>(
	projectType: string,
	path: string,
	page: T,
) {
	return PROJECT_TYPES.has(projectType)
		? { ...page, search: {} }
		: { _tag: 'NotFound' as const, params: { '*': path }, search: {} }
}

/** The pages vue-router declared with a trailing slash, which their URLs keep. */
const SLASHED: ReadonlySet<string> = new Set(['Servers'])

/**
 * `routes.js`'s `meta`. `saveScroll`: back and forward to the page restore its scroll offset.
 * `manualScroll`: the page handles its own scroll position.
 */
export const ROUTE_META: {
	readonly [Tag in AnyRoute['_tag']]?: { readonly saveScroll?: true; readonly manualScroll?: true }
} = {
	Home: { manualScroll: true },
	Browse: { saveScroll: true },
	InstanceContent: { saveScroll: true },
	InstanceContentFilter: { saveScroll: true },
}

const splitUrl = (url: string) => {
	const at = url.search(/[?#]/)
	return at < 0 ? ([url, ''] as const) : ([url.slice(0, at), url.slice(at)] as const)
}

const withSlash = (url: string) => {
	const [path, rest] = splitUrl(url)
	return path.endsWith('/') ? url : `${path}/${rest}`
}

type AnyRoute = typeof routes.Type

const print = (route: AnyRoute) =>
	SLASHED.has(route._tag) ? withSlash(routes.print(route)) : routes.print(route)

/**
 * The App's pages. Matching works as vue-router's did: a URL keeps its trailing slash or lacks
 * one, as it was written, and a page declared with one prints with one.
 */
export const AppRoute: typeof routes = Object.assign(Object.create(routes), {
	resolve: (url: string) =>
		Option.map(routes.resolve(url), (resolved) => {
			if (!resolved.redirected) return resolved
			const [path, rest] = splitUrl(url)
			const bare = Option.getOrUndefined(routes.resolve(path.replace(/\/+$/, '') + rest))
			// Only the slash changed it: vue-router left such a URL as it was.
			return bare && !bare.redirected && bare.route._tag === resolved.route._tag
				? { ...resolved, redirected: false }
				: resolved
		}),
	print,
	printPath: (route: AnyRoute) =>
		SLASHED.has(route._tag) ? withSlash(routes.printPath(route)) : routes.printPath(route),
	Servers: Object.assign((...args: Parameters<typeof routes.Servers>) => routes.Servers(...args), {
		href: (...args: Parameters<typeof routes.Servers.href>) =>
			withSlash(routes.Servers.href(...args)),
	}),
})
