import type { Page } from 'playwright-core'

export type Side = 'modrinth' | 'amberite'

export type Screen = {
	readonly name: string
	/** The same in both apps, or one for each. `{Name}` is the id of the instance or server so named. */
	readonly path: string | Readonly<Record<Side, string>>
	/** Something the screen only shows once it has loaded. */
	readonly shows: string | Readonly<Record<Side, string>>
	/** Brings the screen into the state to compare, such as a menu open. */
	readonly act?: (page: Page, side: Side) => Promise<void>
}

const button = (page: Page, name: string | RegExp) =>
	page.getByRole('button', { name }).first().click()
const search = (page: Page, text: string) =>
	page
		.locator('main, .app-viewport')
		.getByPlaceholder(/search/i)
		.first()
		.fill(text)
/** Modrinth's boxes are buttons or checkboxes, by page. The first one selects everything. */
const select = (page: Page, count: number) =>
	page.evaluate((wanted) => {
		const boxes = [...document.querySelectorAll<HTMLElement>('.app-viewport [role=checkbox]')]
		for (const box of boxes.slice(1, wanted + 1)) box.click()
	}, count)

const content = '/instance/{Cozy survival}'
const files = '/instance/{Cozy survival}/files'
const server = '/hosting/manage/{Running server}'

/** The screens of Modrinth App 0.25 that Amberite has, with the states of each worth a look. */
export const SCREENS: ReadonlyArray<Screen> = [
	{ name: 'library', path: '/', shows: 'Plain vanilla' },
	{
		name: 'library-group-menu',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => button(page, /^group by/i),
	},
	{
		name: 'library-sort-menu',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => button(page, /^sort/i),
	},
	{
		name: 'library-card-menu',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) =>
			page.locator('.app-viewport').getByText('Cozy survival').last().click({ button: 'right' }),
	},
	{
		name: 'library-search',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => search(page, 'cozy'),
	},
	{
		name: 'library-search-empty',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => search(page, 'zzzz'),
	},
	{
		name: 'create-instance',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => button(page, /new instance/i),
	},

	{ name: 'discover-modpacks', path: '/browse/modpack', shows: 'Fabulously Optimized' },
	{ name: 'discover-mods', path: '/browse/mod', shows: 'Fabric API' },
	{
		name: 'discover-search-empty',
		path: '/browse/mod?q=zzzzqqqqzzzz',
		shows: 'No results',
	},
	{ name: 'project', path: '/project/sodium', shows: 'Compatibility' },
	{ name: 'project-versions', path: '/project/sodium/versions', shows: 'Date published' },

	{ name: 'content', path: content, shows: 'Mod Menu' },
	{
		name: 'content-group-menu',
		path: content,
		shows: 'Mod Menu',
		act: (page) => button(page, /^group by|no grouping/i),
	},
	{
		name: 'content-filter-menu',
		path: content,
		shows: 'Mod Menu',
		act: (page) => button(page, /add filter/i),
	},
	{
		name: 'content-updates',
		path: content,
		shows: 'Mod Menu',
		act: (page) => button(page, /^updates/i),
	},
	{ name: 'content-selected', path: content, shows: 'Mod Menu', act: (page) => select(page, 2) },
	{
		name: 'content-search-empty',
		path: content,
		shows: 'Mod Menu',
		act: (page) => search(page, 'zzzz'),
	},
	{
		name: 'content-new-group',
		path: content,
		shows: 'Mod Menu',
		act: (page) => button(page, /new group/i),
	},
	{
		name: 'content-resource-packs',
		path: content,
		shows: 'Mod Menu',
		act: (page) =>
			page
				.getByRole('tab', { name: /resource packs/i })
				.first()
				.click(),
	},
	{
		name: 'content-empty',
		path: '/instance/{Plain vanilla}',
		shows: 'Plain vanilla',
	},
	{ name: 'content-modpack', path: '/instance/{Fabulously Optimized}', shows: 'modpack' },

	{ name: 'files', path: files, shows: 'options.txt' },
	{
		name: 'files-add-menu',
		path: files,
		shows: 'options.txt',
		act: (page) => button(page, /more ways to add files|more create options/i),
	},
	{
		name: 'files-row-menu',
		path: files,
		shows: 'options.txt',
		act: (page) => page.getByText('options.txt').first().click({ button: 'right' }),
	},
	{ name: 'files-selected', path: files, shows: 'options.txt', act: (page) => select(page, 2) },
	{
		name: 'files-editor',
		path: files,
		shows: 'options.txt',
		act: (page) => page.getByText('options.txt').first().click(),
	},
	{
		name: 'files-search-empty',
		path: files,
		shows: 'options.txt',
		act: (page) => search(page, 'zzzz'),
	},

	{ name: 'screenshots', path: '/screenshots', shows: 'Cozy survival' },
	{
		name: 'screenshots-group-menu',
		path: '/screenshots',
		shows: 'Cozy survival',
		act: (page) => button(page, /^group by|^date$/i),
	},
	{
		name: 'screenshots-selected',
		path: '/screenshots',
		shows: 'Cozy survival',
		act: async (page) => {
			const boxes = page.getByRole('button', { name: /^select /i })
			await boxes.nth(0).click()
			await boxes.nth(1).click()
		},
	},
	{
		name: 'screenshots-search-empty',
		path: '/screenshots',
		shows: 'Cozy survival',
		act: (page) => search(page, 'zzzz'),
	},

	{ name: 'skins', path: '/skins', shows: 'Default skins' },
	{ name: 'share', path: '/instance/{Cozy survival}/share', shows: 'Invite friends' },
	{
		name: 'profile',
		path: { modrinth: '/user/ui-dev', amberite: '/user/alice' },
		shows: 'Profile',
	},

	{ name: 'servers', path: '/hosting/manage', shows: 'Running server' },
	{ name: 'server-content', path: `${server}/content`, shows: 'Lithium' },
	{ name: 'server-files', path: `${server}/files`, shows: 'server.properties' },
	{ name: 'server-backups', path: `${server}/backups`, shows: 'Before the update' },
	{
		name: 'server-access',
		path: `${server}/access`,
		shows: { modrinth: 'ui-dev', amberite: 'alice' },
	},
	{
		name: 'settings',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => button(page, /^settings$/i),
	},
]
