// The screens both Apps must match: where each one starts and the steps that reach it. Both Apps
// get the same steps, so a step names what a person sees, not how either App builds it.

/**
 * One thing a person does. `click` finds a tab, link, button, menu item or checkbox by its name,
 * the first on the page unless `last` is set. `clickText` clicks the first text that reads
 * exactly so, for what one App makes clickable with no role.
 */
export type Step =
	| { readonly click: string; readonly last?: true }
	| { readonly clickText: string }
	| { readonly clickFirst: string }
	| { readonly type: string; readonly into: string }

export interface State {
	/** `<area>/<state>`. The area is the page an agent owns. */
	readonly id: string
	/** The route the App opens before the steps. */
	readonly at: string
	readonly steps: ReadonlyArray<Step>
	/** The page fills the right panel too, as Browse does with its filters. */
	readonly panel?: boolean
	/** The whole window: the title bar, left rail and right panel the shell draws. */
	readonly whole?: true
	/** Share of pixels allowed to differ, from 0 to 1, when the default does not suit. */
	readonly margin?: number
	/** Why the margin differs. */
	readonly why?: string
}

/**
 * The part of the screen a state's page owns: all but the title bar and left rail, and the right
 * panel only when the page fills it. The shell's own states check the rest.
 */
export const areaOf = (state: State) =>
	state.whole
		? { x: 0, y: 0, width: 1280, height: 800 }
		: {
				x: 64,
				y: 48,
				width: (state.panel ? 1280 : 980) - 64,
				height: 800 - 48,
			}

/** The App's own links to the one instance the fixture has. */
const openSurvival: Step = { clickFirst: 'a[href^="/instance/"]' }

export const STATES: ReadonlyArray<State> = [
	{ id: 'home', at: '/', steps: [] },
	{ id: 'skins', at: '/skins', steps: [] },
	{ id: 'screenshots', at: '/screenshots', steps: [] },
	{ id: 'servers', at: '/hosting/manage', steps: [] },
	{ id: 'project/gallery', at: '/project/sodium/gallery', panel: true, steps: [] },
	{ id: 'project/description', at: '/project/sodium', panel: true, steps: [] },
	{ id: 'project/versions', at: '/project/sodium/versions', panel: true, steps: [] },
	// Sodium 0.8.15 for Fabric 1.21.1.
	{ id: 'project/version', at: '/project/sodium/version/P6SEPTir', panel: true, steps: [] },
	{ id: 'project/server', at: '/project/aero-server', panel: true, steps: [] },
	{
		id: 'project/license',
		at: '/project/lithium',
		panel: true,
		steps: [{ clickText: 'LGPL-3.0-only' }],
	},
	{
		id: 'project/for-instance',
		at: '/',
		panel: true,
		steps: [
			openSurvival,
			{ click: 'Browse content' },
			{ type: 'sodium', into: 'Search' },
			{ clickFirst: 'a[href*="/project/"]' },
		],
	},
	{ id: 'browse/modpacks', at: '/browse/modpack', panel: true, steps: [] },
	{ id: 'browse/mods', at: '/browse/mod', panel: true, steps: [] },
	{ id: 'browse/resource-packs', at: '/browse/resourcepack', panel: true, steps: [] },
	{ id: 'browse/data-packs', at: '/browse/datapack', panel: true, steps: [] },
	{ id: 'browse/shaders', at: '/browse/shader', panel: true, steps: [] },
	{ id: 'browse/servers', at: '/browse/server', panel: true, steps: [] },
	{ id: 'browse/tab-mods', at: '/browse/modpack', panel: true, steps: [{ click: 'Mods' }] },
	{ id: 'browse/page-2', at: '/browse/mod', panel: true, steps: [{ click: '2' }] },
	{
		id: 'browse/search',
		at: '/browse/mod',
		panel: true,
		steps: [{ type: 'sodium', into: 'Search' }],
	},
	{
		id: 'browse/no-results',
		at: '/browse/mod',
		panel: true,
		steps: [{ type: 'qzxwvplmkj', into: 'Search' }],
	},
	{
		id: 'browse/from-instance',
		at: '/',
		panel: true,
		steps: [openSurvival, { click: 'Browse content' }],
	},

	{ id: 'instance/content', at: '/', steps: [openSurvival] },
	{ id: 'instance/content-mods', at: '/', steps: [openSurvival, { click: 'Mods' }] },
	{
		id: 'instance/content-search-empty',
		at: '/',
		steps: [openSurvival, { type: 'qzxwvplmkj', into: 'Search' }],
	},
	{ id: 'instance/files', at: '/', steps: [openSurvival, { click: 'Files' }] },
	{ id: 'instance/logs', at: '/', steps: [openSurvival, { click: 'Logs' }] },
	{ id: 'instance/worlds', at: '/', steps: [openSurvival, { click: 'Worlds' }] },
	{ id: 'instance/share', at: '/', steps: [openSurvival, { click: 'Share' }] },
	{ id: 'instance/history', at: '/', steps: [openSurvival, { click: 'History' }] },
	{
		id: 'instance/history-open',
		at: '/',
		// The header's badge also says Shared, so the row is the last one.
		steps: [openSurvival, { click: 'History' }, { click: 'Shared', last: true }],
	},
	// Last, so the old App has finished its start-up downloads and the title bar shows none.
	{ id: 'shell', at: '/', whole: true, steps: [] },
]
