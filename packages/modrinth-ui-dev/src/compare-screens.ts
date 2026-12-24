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
	/** Which App of the stack to look at, the first by default. */
	readonly amberiteApp?: number
	/** Other answers for Modrinth's side, by the end of the address asked for. */
	readonly modrinthAnswers?: Readonly<Record<string, (answer: unknown) => unknown>>
}

// The cards of both apps lie under a link that takes the click, so clicks on their text are forced.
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
/** Presses the round selection buttons of the first `count` cards. */
const selectCards = (page: Page, count: number) =>
	page.evaluate((wanted) => {
		const buttons = document.querySelectorAll<HTMLElement>(
			'.app-viewport button[aria-label^="Select "]',
		)
		for (const each of [...buttons].slice(0, wanted)) each.click()
	}, count)
const cloudTab = async (page: Page) => {
	await page.getByRole('tab', { name: 'Cloud' }).first().click()
	await page.mouse.move(0, 0)
}
const INSTANCES = 'instance_list'
const SHARES = '/v1/instances'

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
			page
				.locator('.app-viewport')
				.getByText('Cozy survival')
				.filter({ visible: true })
				.last()
				.click({ button: 'right', force: true }),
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
		name: 'library-selected',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => selectCards(page, 2),
	},
	{
		name: 'library-empty',
		path: '/',
		shows: 'Library',
		amberiteApp: 1,
		modrinthAnswers: { [INSTANCES]: () => [], [SHARES]: () => [] },
		act: async (page, side) => {
			if (side === 'modrinth') return
			const only = page.locator('.app-viewport').getByText('Weekend adventure').last()
			// Hidden already when this ran before.
			if (!(await only.isVisible())) return
			await only.click({ button: 'right', force: true })
			await page.getByRole('menuitem', { name: /hide from library/i }).click()
		},
	},
	{ name: 'library-cloud', path: '/', shows: 'Plain vanilla', act: cloudTab },
	{
		name: 'library-cloud-card-menu',
		path: '/',
		shows: 'Plain vanilla',
		act: async (page) => {
			await cloudTab(page)
			await page
				.locator('.app-viewport')
				.getByText('Weekend adventure')
				.filter({ visible: true })
				.last()
				.click({ button: 'right', force: true })
		},
	},
	{
		name: 'library-cloud-selected',
		path: '/',
		shows: 'Plain vanilla',
		act: async (page) => {
			await cloudTab(page)
			await page.locator('.app-viewport').getByText('Weekend adventure').first().waitFor()
			await selectCards(page, 2)
		},
	},
	{
		name: 'library-cloud-empty',
		path: '/',
		shows: 'Library',
		amberiteApp: 1,
		modrinthAnswers: { [SHARES]: () => [] },
		act: cloudTab,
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
		path: '/browse/mod',
		shows: 'Fabric API',
		act: async (page) => {
			await search(page, 'zzzzqqqqzzzz')
			await page.getByText('No results').first().waitFor()
		},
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
		shows: 'No content installed',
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
		act: (page) => page.getByText('options.txt').first().click({ button: 'right', force: true }),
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
		act: (page) => selectCards(page, 2),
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
		shows: 'Joined',
	},

	{ name: 'servers', path: '/hosting/manage', shows: 'Running server' },
	{ name: 'server-overview', path: server, shows: 'CPU' },
	{ name: 'server-content', path: `${server}/content`, shows: 'Lithium' },
	{ name: 'server-files', path: `${server}/files`, shows: 'mods' },
	{ name: 'server-backups', path: `${server}/backups`, shows: 'Before the update' },
	{
		name: 'server-access',
		path: `${server}/access`,
		shows: { modrinth: 'ui-dev', amberite: 'alice' },
	},
	{ name: 'server-play', path: `${server}/play`, shows: 'Play' },
	{
		name: 'server-settings',
		path: server,
		shows: 'CPU',
		act: (page) =>
			page
				.locator('.app-viewport')
				.getByRole('button', { name: /server settings/i })
				.filter({ visible: true })
				.click(),
	},
	{
		name: 'settings',
		path: '/',
		shows: 'Plain vanilla',
		act: (page) => button(page, /^settings$/i),
	},
	// Last, as it leaves an instance behind on our side.
	{
		name: 'library-installing',
		path: '/',
		shows: 'Plain vanilla',
		modrinthAnswers: {
			[INSTANCES]: (answer) =>
				(answer as ReadonlyArray<{ name: string }>).map((instance) =>
					instance.name === 'Cozy survival'
						? { ...instance, install_stage: 'pack_installing' }
						: instance,
				),
		},
		act: async (page, side) => {
			if (side === 'modrinth') return
			await button(page, /new instance/i)
			await button(page, /custom setup/i)
			await page.getByRole('button', { name: 'Create instance' }).last().click()
		},
	},
]
