import * as Schema from 'effect/Schema'
import { Route } from 'effect/ui'

const id = { params: { id: Schema.String } }

/** What sent a server to Browse: its first setup, or starting over. */
export const SetupFrom = Schema.Literals(['onboarding', 'reset-server'])
export type SetupFrom = typeof SetupFrom.Type

/**
 * The instance a page installs to, as the old `?i=` links named it; `core` when it is a server's,
 * and `from` when that server is set up with the project picked.
 */
const target = {
	i: Schema.optional(Schema.String),
	core: Schema.optional(Schema.String),
	from: Schema.optional(SetupFrom),
}
const projectSearch = {
	...target,
	/** The history entry of the Browse page that led here, for the way back to it. */
	b: Schema.optional(Schema.NumberFromString),
	/** The game versions and loaders Browse was filtered by, which the Versions tab starts with. */
	g: Schema.optional(Schema.Array(Schema.String)),
	l: Schema.optional(Schema.Array(Schema.String)),
}
const project = { params: { id: Schema.String }, search: projectSearch }

/**
 * Browse's filters, as the old App's links wrote them: `f` picks categories (`categories:fabric`,
 * or `categories!=fabric` to leave one out) and `g` picks loaders and resolutions the same way.
 */
const browseFilters = {
	f: Schema.optional(Schema.Array(Schema.String)),
	g: Schema.optional(Schema.Array(Schema.String)),
	/** Projects to depend on, as `ID` or `required,optional:ID`; `!=` leaves one out. */
	dep: Schema.optional(Schema.Array(Schema.String)),
	/** `true` hides what the instance already has, as the old App kept it in the link. */
	ai: Schema.optional(Schema.String),
	/** Where a server's content runs, kept from one tab to the next. */
	env: Schema.optional(Schema.Literals(['server_and_player', 'server', 'player'])),
}

/** What a server's page opens with, once: its setup, its settings, or a link to invite friends. */
export const ServerOpens = Schema.Literals(['setup', 'settings', 'installation', 'invite'])
export type ServerOpens = typeof ServerOpens.Type

/** The open folder and file of a Files tab, so Back goes up a folder or closes the file. */
const files = {
	...id,
	search: { path: Schema.optional(Schema.String), editing: Schema.optional(Schema.String) },
}

/** Projects the old `/:projectType/:id` links named, now under `/project/:id`. */
const PROJECT_TYPES = new Set(['mod', 'plugin', 'datapack', 'resourcepack', 'shader', 'modpack'])

// The old `routes.js`, one variant per page. A layout's child pages are variants of their own,
// and the layout component is keyed by the parent's id, so switching tabs keeps its state.
export const AppRoute = Route.union(
	{
		Home: Route.make('/'),
		// A server's pages show inside the tabs of the instance it belongs to.
		ServerManageOverview: Route.make('/hosting/manage/:id', {
			...id,
			search: { open: Schema.optional(ServerOpens) },
		}),
		ServerManagePlay: Route.make('/hosting/manage/:id/play', id),
		ServerManageContent: Route.make('/hosting/manage/:id/content', id),
		ServerManageContentFilter: Route.make('/hosting/manage/:id/content/:type', {
			params: { id: Schema.String, type: Schema.String },
		}),
		ServerManageFiles: Route.make('/hosting/manage/:id/files', files),
		ServerManageBackups: Route.make('/hosting/manage/:id/backups', id),
		ServerManageAccess: Route.make('/hosting/manage/:id/access', id),
		ServerManageHistory: Route.make('/hosting/manage/:id/history', id),
		Browse: Route.make('/browse/:projectType', {
			params: { projectType: Schema.String },
			search: { ...target, ...browseFilters },
		}),
		Skins: Route.make('/skins'),
		Screenshots: Route.make('/screenshots'),
		// `/user/:user/:projectType?`: an optional param is two routes.
		User: Route.make('/user/:user', { params: { user: Schema.String } }),
		UserProjects: Route.make('/user/:user/:projectType', {
			params: { user: Schema.String, projectType: Schema.String },
		}),
		Description: Route.make('/project/:id', project),
		Versions: Route.make('/project/:id/versions', project),
		Version: Route.make('/project/:id/version/:version', {
			params: { id: Schema.String, version: Schema.String },
			search: projectSearch,
		}),
		Gallery: Route.make('/project/:id/gallery', project),
		InstanceContent: Route.make('/instance/:id', {
			...id,
			/** `?settings=true` opens the instance's settings, once. */
			search: { settings: Schema.optional(Schema.String) },
		}),
		/** The instance's servers together. One server's overview is `ServerManageOverview`. */
		InstanceOverview: Route.make('/instance/:id/overview', id),
		InstanceWorlds: Route.make('/instance/:id/worlds', {
			...id,
			/** The world or server a card on Home led to, as `worldId` names it. */
			search: { highlight: Schema.optional(Schema.String) },
		}),
		InstanceShare: Route.make('/instance/:id/share', id),
		InstanceHistory: Route.make('/instance/:id/history', id),
		InstanceContentFilter: Route.make('/instance/:id/projects/:type', {
			params: { id: Schema.String, type: Schema.String },
		}),
		InstanceFiles: Route.make('/instance/:id/files', files),
		InstanceScreenshots: Route.make('/instance/:id/screenshots', id),
		InstanceLogs: Route.make('/instance/:id/logs', id),
		NotFound: Route.make('/*'),
	},
	// The old site's project links: `/mod/:id/versions` is `/project/:id/versions`.
	Route.redirect('/:projectType/:id', ({ projectType, id }, search) =>
		projectPage(
			projectType,
			`${projectType}/${id}`,
			{ _tag: 'Description', params: { id } },
			search,
		),
	),
	Route.redirect('/:projectType/:id/versions', ({ projectType, id }, search) =>
		projectPage(
			projectType,
			`${projectType}/${id}/versions`,
			{ _tag: 'Versions', params: { id } },
			search,
		),
	),
	Route.redirect('/:projectType/:id/version/:version', ({ projectType, id, version }, search) =>
		projectPage(
			projectType,
			`${projectType}/${id}/version/${version}`,
			{ _tag: 'Version', params: { id, version } },
			search,
		),
	),
	Route.redirect('/:projectType/:id/gallery', ({ projectType, id }, search) =>
		projectPage(
			projectType,
			`${projectType}/${id}/gallery`,
			{ _tag: 'Gallery', params: { id } },
			search,
		),
	),
)

/** Where an old project link goes: its page for a project type, else not found. */
function projectPage<const T extends { readonly _tag: string; readonly params: object }>(
	projectType: string,
	path: string,
	page: T,
	search: Readonly<Record<string, string | ReadonlyArray<string>>>,
) {
	const { i, core } = search
	return PROJECT_TYPES.has(projectType)
		? {
				...page,
				search: {
					...(typeof i === 'string' ? { i } : {}),
					...(typeof core === 'string' ? { core } : {}),
				},
			}
		: { _tag: 'NotFound' as const, params: { '*': path }, search: {} }
}
