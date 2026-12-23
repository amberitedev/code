import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeUtil from 'node:util'

import { chromium, type Page } from 'playwright-core'

import { prepareCheckout, sharedFolder } from './checkout.ts'
import { type Screen, SCREENS, type Side } from './compare-screens.ts'
import { startServer } from './server.ts'

const USAGE = `Photographs the same screens of Modrinth App and of Amberite, and puts them side by side.

  vp run modrinth:compare modrinth [screen...]   starts Modrinth's UI for it, and stops it after
  vp run modrinth:compare amberite [screen...]   uses this checkout's running stack

  --ref   Modrinth's version, v0.25.1 by default.

One side at a time, as both at once take more memory than most computers have to spare. The pairs
are in .data/compare/index.html. For the same data on both sides, start the stack with
\`vp run dev modrinth\`. A name also takes every screen that starts with it.`

const SIZES = [
	{ width: 1100, height: 700 },
	{ width: 1280, height: 800 },
	{ width: 1920, height: 1080 },
]

/** What `fixtures/modrinth.ts` and Modrinth's side both have. */
const NAMES = ['Cozy survival', 'Plain vanilla', 'Fabulously Optimized', 'Running server']

const { values, positionals } = NodeUtil.parseArgs({
	allowPositionals: true,
	options: {
		ref: { type: 'string', default: 'v0.25.1' },
		help: { type: 'boolean', short: 'h' },
	},
})
const [side, ...names] = positionals
if (values.help || (side !== 'modrinth' && side !== 'amberite')) {
	console.log(USAGE)
	process.exit(values.help ? 0 : 1)
}

const worktree = NodePath.resolve(import.meta.dirname, '../../..')
const output = NodePath.join(worktree, '.data/compare')
const screens = SCREENS.filter(
	({ name }) => names.length === 0 || names.some((prefix) => name.startsWith(prefix)),
)
const sizeName = ({ width, height }: (typeof SIZES)[number]) => `${width}x${height}`
const picture = (of: Side, screen: Screen, size: (typeof SIZES)[number]) =>
	`${of}/${screen.name}-${sizeName(size)}.png`

const app = side === 'modrinth' ? await modrinth() : amberite()
const browser = await chromium.launch({ channel: 'chrome' })
try {
	const page = await browser.newPage({ viewport: SIZES[1] })
	page.setDefaultTimeout(10_000)
	const ids = await namedIds(page, side)
	NodeFS.mkdirSync(NodePath.join(output, side), { recursive: true })
	for (const screen of screens) {
		const problem = await photograph(page, screen, side, ids)
		console.log(problem === undefined ? `  ${screen.name}` : `! ${screen.name}: ${problem}`)
	}
} finally {
	await browser.close()
	await app.close()
}
NodeFS.writeFileSync(NodePath.join(output, 'index.html'), pairs())
console.log(`The pairs are in ${NodePath.join(output, 'index.html')}`)
process.exit()

async function modrinth() {
	const shared = sharedFolder(worktree)
	const port = 1478
	const server = await startServer({
		checkout: await prepareCheckout(values.ref, NodePath.join(shared, 'checkouts')),
		port,
		dataFolder: NodePath.join(worktree, '.data/modrinth-ui', String(port)),
		cacheFolder: NodePath.join(shared, 'api'),
		report: () => undefined,
	})
	return { origin: server.origin, close: () => server.close() }
}

/** The first App of the stack `vp run dev` started here. */
function amberite() {
	const file = NodePath.join(worktree, '.data/runtime.json')
	const stack: { apps?: ReadonlyArray<{ tabUrl: string }> } = NodeFS.existsSync(file)
		? JSON.parse(NodeFS.readFileSync(file, 'utf8'))
		: {}
	const url = stack.apps?.[0]?.tabUrl
	if (url === undefined) throw new Error('No stack runs here. Start one: vp run dev modrinth')
	return { origin: new URL(url).origin, close: async () => undefined }
}

/** The ids of the instances and servers by name. Modrinth's never change, and Amberite makes its own. */
async function namedIds(page: Page, of: Side) {
	// The first load is slow: Vite prepares its libraries.
	page.setDefaultTimeout(120_000)
	await page.goto(app.origin, { waitUntil: 'commit' })
	await page.locator('.app-viewport').getByText('Cozy survival').first().waitFor()
	page.setDefaultTimeout(10_000)
	if (of === 'modrinth')
		return new Map([
			['Cozy survival', 'survival'],
			['Plain vanilla', 'vanilla'],
			['Fabulously Optimized', 'modpack'],
			['Running server', 'running'],
		])
	const ids = new Map<string, string>()
	const read = async (links: string) => {
		for (const link of await page.locator(links).all()) {
			const id = (await link.getAttribute('href'))
				?.split(/[/?]/)
				.at(links.includes('manage') ? 3 : 2)
			const text = `${await link.getAttribute('aria-label')} ${await link.textContent()}`
			const name = NAMES.find((each) => text.includes(each))
			if (id !== undefined && name !== undefined) ids.set(name, id)
		}
	}
	await read('a[href^="/instance/"]')
	await page.goto(`${app.origin}/hosting/manage`)
	await page.locator('.app-viewport').getByText('Running server').first().waitFor()
	await read('a[href^="/hosting/manage/"]')
	return ids
}

/** Answers what went wrong, having taken the pictures all the same. */
async function photograph(page: Page, screen: Screen, of: Side, ids: ReadonlyMap<string, string>) {
	const path = typeof screen.path === 'string' ? screen.path : screen.path[of]
	const shows = typeof screen.shows === 'string' ? screen.shows : screen.shows[of]
	let problem: string | undefined
	try {
		await page.setViewportSize(SIZES[1]!)
		// Both apps remember filters and folded groups, which the screen before may have set.
		await page.evaluate(() => {
			localStorage.clear()
			sessionStorage.clear()
		})
		const named = path.replace(/\{(.+?)\}/, (_, name: string) => ids.get(name) ?? name)
		await page.goto(app.origin + named, { waitUntil: 'domcontentloaded' })
		await page.locator('.app-viewport').getByText(shows).first().waitFor()
		await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined)
		// Modrinth's side starts with the checklist done.
		const checklist = page.getByRole('button', { name: 'Dismiss' }).first()
		if (await checklist.isVisible()) await checklist.click()
		await screen.act?.(page, of)
	} catch (error) {
		problem = String(error).split('\n')[0]
	}
	for (const size of SIZES) {
		await page.setViewportSize(size)
		await page.evaluate(() => new Promise((done) => setTimeout(done, 350)))
		await page.screenshot({
			path: NodePath.join(output, picture(of, screen, size)),
			animations: 'disabled',
		})
	}
	return problem
}

function pairs() {
	const row = (screen: Screen) => {
		const both = (size: (typeof SIZES)[number]) =>
			(['modrinth', 'amberite'] as const)
				.map((of) => picture(of, screen, size))
				.map((file) =>
					NodeFS.existsSync(NodePath.join(output, file))
						? `<a href="${file}"><img loading="lazy" src="${file}" alt="${file}"></a>`
						: '<p>Not taken yet</p>',
				)
				.join('')
		return `<h2 id="${screen.name}">${screen.name}</h2>${SIZES.map(
			(size) => `<div class="pair" data-size="${sizeName(size)}">${both(size)}</div>`,
		).join('')}`
	}
	const choices = SIZES.map(
		(size, index) =>
			`<label><input type="radio" name="size" value="${sizeName(size)}"${index === 1 ? ' checked' : ''}> ${sizeName(size)}</label>`,
	).join(' ')
	const shown = SIZES.map(
		(size) =>
			`body:has([value="${sizeName(size)}"]:checked) [data-size="${sizeName(size)}"]{display:grid}`,
	).join('')
	return `<!doctype html><meta charset="utf-8"><title>Modrinth and Amberite</title>
<style>body{margin:0;padding:16px;background:#111;color:#eee;font-family:Inter,sans-serif}
header{position:sticky;top:0;background:#111;padding:8px 0}.pair{display:none;grid-template-columns:1fr 1fr;gap:12px}
img{width:100%;display:block}${shown}</style>
<header>Modrinth ${values.ref} left, Amberite right. ${choices}</header>${SCREENS.map(row).join('\n')}`
}
