// The screens both Apps must match: where each one starts and the steps that reach it. Both Apps
// get the same steps, so a step names what a person sees, not how either App builds it.

/**
 * One thing a person does. `click` finds a tab, link, button, menu item or checkbox by its name,
 * the first on the page unless `last` is set. `clickText` clicks the first text that reads
 * exactly so, for what one App makes clickable with no role. `hover` and `focus` find theirs as
 * `click` does and leave the pointer or keyboard focus there for the picture. `press` is a key.
 */
export type Step =
	| { readonly click: string; readonly last?: true }
	| { readonly clickText: string }
	| { readonly clickFirst: string }
	| { readonly type: string; readonly into: string }
	| { readonly hover: string; readonly last?: true }
	| { readonly hoverFirst: string }
	| { readonly focus: string }
	| { readonly press: string }

/** A window size. The App's window opens at `normal` and can shrink to `small`. */
export interface Size {
	readonly name: 'normal' | 'small' | 'large'
	readonly width: number
	readonly height: number
}

const SIZES: ReadonlyArray<Size> = [
	{ name: 'normal', width: 1280, height: 800 },
	// The window's smallest, from tauri.conf.json.
	{ name: 'small', width: 1100, height: 700 },
	{ name: 'large', width: 1920, height: 1080 },
]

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
	/** Only these sizes, when the others would show nothing new. Every size otherwise. */
	readonly sizes?: ReadonlyArray<Size['name']>
}

/** The right panel's width, which stays the same at every size. */
const PANEL = 300
/** The title bar's height and the left rail's width. */
const [BAR, RAIL] = [48, 64]

/**
 * The part of the screen a state's page owns: all but the title bar and left rail, and the right
 * panel only when the page fills it. The shell's own states check the rest.
 */
export const areaOf = (state: State, size: Size) =>
	state.whole
		? { x: 0, y: 0, width: size.width, height: size.height }
		: {
				x: RAIL,
				y: BAR,
				width: (state.panel ? size.width : size.width - PANEL) - RAIL,
				height: size.height - BAR,
			}

/** The App's own links to the one instance the fixture has. */
const openSurvival: Step = { clickFirst: 'a[href^="/instance/"]' }

const STATES: ReadonlyArray<State> = [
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

	// What a pointer or keyboard does to a screen, and the menus and dialogs it opens, at one size.
	{ id: 'home/hover-new-instance', at: '/', sizes: ['normal'], steps: [{ hover: 'New instance' }] },
	{ id: 'home/sort-menu', at: '/', sizes: ['normal'], steps: [{ click: 'Last played' }] },
	{
		id: 'home/new-instance',
		at: '/',
		sizes: ['normal'],
		whole: true,
		steps: [{ click: 'New instance' }],
	},
	{
		id: 'home/new-instance-closed',
		at: '/',
		sizes: ['normal'],
		whole: true,
		// The old dialog ignores Escape (its project search swallows the key), so close it the way both take.
		steps: [{ click: 'New instance' }, { click: 'Close' }],
	},
	{
		id: 'instance/hover-row',
		at: '/',
		sizes: ['normal'],
		steps: [openSurvival, { hover: 'FerriteCore' }],
	},
	{
		id: 'instance/sort-menu',
		at: '/',
		sizes: ['normal'],
		steps: [openSurvival, { click: 'Name (A-Z)' }],
	},
	{
		id: 'instance/focus-tab',
		at: '/',
		sizes: ['normal'],
		steps: [openSurvival, { focus: 'Files' }],
	},
	{
		id: 'instance/history-hover',
		at: '/',
		sizes: ['normal'],
		steps: [openSurvival, { click: 'History' }, { hover: 'Shared', last: true }],
	},
	{
		id: 'browse/hover-card',
		at: '/browse/mod',
		panel: true,
		sizes: ['normal'],
		steps: [{ hoverFirst: 'a[href*="/project/"]' }],
	},
	{
		id: 'browse/sort-menu',
		at: '/browse/mod',
		panel: true,
		sizes: ['normal'],
		steps: [{ click: 'Sort by: Relevance' }],
	},
	{
		id: 'browse/focus-search',
		at: '/browse/mod',
		panel: true,
		sizes: ['normal'],
		steps: [{ focus: 'Search' }],
	},
	{
		id: 'project/hover-install',
		at: '/project/sodium',
		panel: true,
		sizes: ['normal'],
		steps: [{ hover: 'Install' }],
	},
	{
		id: 'project/install',
		at: '/project/sodium',
		whole: true,
		sizes: ['normal'],
		steps: [{ click: 'Install' }],
	},
	// The rail's link to the fixture's one instance, and its tooltip.
	{
		id: 'shell/hover-rail',
		at: '/browse/mod',
		whole: true,
		sizes: ['normal'],
		steps: [{ hoverFirst: 'a[href^="/instance/"]' }],
	},

	// Last, so the old App has finished its start-up downloads and the title bar shows none.
	{ id: 'shell', at: '/', whole: true, steps: [] },
]

/** One state at one size: what is captured and compared. */
export interface Case {
	readonly state: State
	readonly size: Size
	/** The state's id, with `@small` or `@large` after it away from the normal size. */
	readonly id: string
}

/** In the states' order, so the shell's cases still come last. */
export const CASES: ReadonlyArray<Case> = STATES.flatMap((state) =>
	SIZES.filter((size) => !state.sizes || state.sizes.includes(size.name)).map((size) => ({
		state,
		size,
		id: size.name === 'normal' ? state.id : `${state.id}@${size.name}`,
	})),
)
