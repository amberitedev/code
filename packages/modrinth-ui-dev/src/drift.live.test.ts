import * as NodeNet from 'node:net'
import * as NodePath from 'node:path'

import { type Browser, chromium } from 'playwright-core'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'
import { WebSocket } from 'ws'

import { prepareCheckout, sharedFolder } from './checkout.ts'
import { apiVariables, startServer } from './server.ts'

// Starts the real server on Modrinth's latest source and asks it what the app asks. It runs as
// `vp run test:modrinth-ui`, not with the unit tests: it needs the network, and it fails when Modrinth
// changes something we depend on, not when we do.

/** Asked for by Tauri's own packages, so no `invoke` in Modrinth's source names them. */
const TAURI_COMMANDS = ['plugin:app|version']

const PORT = 1477
const ID = 'survival'
const WORLD = '/v1/servers/running/worlds/running-world'

const worktree = NodePath.resolve(import.meta.dirname, '../../..')
const reports: Array<string> = []
let server: Awaited<ReturnType<typeof startServer>>
let browser: Browser

// Vite works in this process, and Node gives up on `::1` if that keeps it busy for 250 ms.
NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(10_000)

beforeAll(async () => {
	const shared = sharedFolder(worktree)
	server = await startServer({
		checkout: await prepareCheckout('main', NodePath.join(shared, 'checkouts')),
		port: PORT,
		dataFolder: NodePath.join(worktree, '.data/modrinth-ui', String(PORT)),
		cacheFolder: NodePath.join(shared, 'api'),
		report: (message) => reports.push(message),
	})
	browser = await chromium.launch({ channel: 'chrome' })
})
afterAll(async () => {
	await browser?.close()
	await server?.close()
})

/** Fails on anything the server said about its own answers since the last look. */
function expectRightAnswers() {
	const advice = 'Fix these in src/handlers, or see src/accepted-gaps.txt where empty is right'
	expect(reports.splice(0), advice).toEqual([])
}

async function ask(path: string, init?: RequestInit) {
	const response = await fetch(`${server.origin}/__dev/${path}`, init)
	const text = await response.text()
	expect(response.ok, `${path} answered ${response.status}: ${text}`).toBe(true)
	return text ? JSON.parse(text) : undefined
}
const post = (path: string, body: unknown, method = 'POST') =>
	ask(path, {
		method,
		body: JSON.stringify(body),
		headers: { 'content-type': 'application/json' },
	})
const invoke = (command: string, args: object = {}) =>
	post(`invoke/${encodeURIComponent(command)}`, args)
const instance = (command: string, args: object = {}) =>
	invoke(`plugin:instance|instance_${command}`, args)

it('answers only what the app still asks for', () => {
	const asked = new Set(
		server.contract.requests.map(({ method, api, path }) => `${method} ${api} ${path}`),
	)
	const gone = [
		...Object.keys(server.commands).filter(
			(name) => !server.contract.commands[name] && !TAURI_COMMANDS.includes(name),
		),
		...server.routes
			.map(({ method, api, path }) => `${method} ${api} ${path.replace(/:\w+/g, '*')}`)
			.filter((key) => !asked.has(key)),
	]
	expect(gone).toEqual([])
})

it('reads the arguments and answers the shapes the app uses', async () => {
	const project = await invoke('plugin:cache|get_project', { id: 'sodium' })
	const [version] = await invoke('plugin:cache|get_project_versions', { projectId: project.id })
	const cached = {
		project: project.id,
		project_v3: project.id,
		version: version.id,
		team: project.team,
		organization: project.organization,
		user: 'jellysquid3',
	}
	await Promise.all(
		Object.entries(cached).flatMap(([kind, id]) => [
			invoke(`plugin:cache|get_${kind}`, { id }),
			invoke(`plugin:cache|get_${kind}_many`, { ids: [id] }),
		]),
	)

	const args = {
		instanceId: ID,
		instanceIds: [ID],
		userId: 'uiDevUsr',
		projectId: project.id,
		projectType: 'mod',
		targets: [{ game_version: '1.21.1', loader: 'fabric' }],
		loader: 'fabric',
		limit: 5,
		path: '/',
		query: 'jellysquid3',
	}
	const reads = Object.keys(server.commands).filter(
		(name) =>
			/[|_](?:get|list|check|search)(?:_|$)/.test(name) &&
			!/^plugin:cache|install_job_get|modpack_preview|output_by_filename/.test(name),
	)
	expect(reads.length).toBeGreaterThan(30)
	await Promise.all(reads.map((name) => invoke(name, args)))
	await invoke('plugin:cache|get_search_results_v3', { id: '?query=sodium&limit=5' })
	// Read out of Modrinth's Rust source, so a new layout there leaves none.
	expect(await invoke('plugin:minecraft-skins|get_available_skins')).not.toEqual([])
	expectRightAnswers()
})

it('changes one preference and keeps the rest', async () => {
	const patch = (behavior: object) =>
		invoke('plugin:users|patch_user_preferences', { userId: 'uiDevUsr', preferences: { behavior } })
	const before = await patch({ show_jump_in: true })
	const after = await patch({ show_jump_in: false })
	expect(after).toEqual({ ...before, behavior: { ...before.behavior, show_jump_in: false } })
	expectRightAnswers()
})

it('keeps what the app changes about an instance', async () => {
	const request = { name: 'Drift', gameVersion: '1.21.1', loader: 'fabric', loaderVersion: null }
	const job = await invoke('plugin:install|install_create_instance', { request })
	const instanceId = job.instance_id
	const plan = await instance('install_project_with_dependencies', {
		instanceId,
		request: { project_id: 'modmenu', content_type: 'mod' },
	})
	expect(plan.dependencies.length).toBeGreaterThan(0)

	const [added] = await instance('get_content_items', { instanceId })
	const projectPath = await instance('toggle_disable_project', {
		instanceId,
		projectPath: added.file_path,
	})
	const [disabled] = await instance('get_content_items', { instanceId })
	expect(disabled).toMatchObject({ enabled: false, file_path: projectPath })
	await instance('remove_project', { instanceId, projectPath })

	await instance('edit', { instanceId, editInstance: { name: 'Renamed' } })
	expect(await instance('get', { instanceId })).toMatchObject({ name: 'Renamed' })
	await instance('run', { instanceId })
	expect(await invoke('plugin:process|process_get_all')).toHaveLength(1)
	await instance('kill', { instanceId })

	const link = await instance('share_create_invite_link', { instanceId, maxUses: 5 })
	expect(await instance('share_get_invites', { instanceId })).toMatchObject([{ id: link.inviteId }])
	await instance('share_publish', { instanceId, filePaths: [] })
	expect((await instance('get', { instanceId })).shared_instance).toMatchObject({ role: 'owner' })
	await instance('share_unpublish', { instanceId })
	await instance('remove', { instanceId })
	expect(await instance('get', { instanceId })).toBeNull()
	expectRightAnswers()
})

it('answers every API route it handles, and the hosting pages', async () => {
	const reads = server.routes.filter(({ method, api }) => method === 'GET' && api !== 'kyros')
	await Promise.all(
		reads.map(({ api, path }) => {
			const id = api === 'archon' ? 'running' : 'uiDevUsr'
			const named = path.replace(':id', id).replace(':world', 'running-world')
			return ask(`${api}${named.replace(':name', 'free')}`)
		}),
	)
	const { url } = await ask('archon/modrinth/v0/servers/running/fs')
	const files = url.replace(`${server.origin}/__dev/`, '')
	await fetch(`${server.origin}/__dev/${files}/create?path=/a.txt&type=file`, { method: 'POST' })
	const { items } = await ask(`${files}/list?path=/`)
	expect(items.map((item: { name: string }) => item.name)).toContain('a.txt')

	const backup = await post(`archon${WORLD}/backups-queue`, { name: 'Drift' })
	const { backups } = await ask(`archon${WORLD}/backups-queue/with-options`)
	expect(backups).toContainEqual(expect.objectContaining({ id: backup.id, name: 'Drift' }))
	expectRightAnswers()
})

it('follows a server over its socket and its stream of changes', async () => {
	const stream = await fetch(`${server.origin}/__dev/archon/v1/sync?scope=server:running`)
	const reader = stream.body?.pipeThrough(new TextDecoderStream()).getReader()
	await reader?.read()

	const { url, token } = await ask('archon/modrinth/v0/servers/running/ws')
	const socket = new WebSocket(url)
	const power = (action: string) => post('archon/modrinth/v0/servers/running/power', { action })
	let stopped = false
	const restarted = new Promise<void>((resolve, reject) => {
		socket.on('message', (data) => {
			const event = JSON.parse(String(data))
			if (event.event === 'auth-ok') power('Stop').catch(reject)
			if (event.event !== 'state') return
			if (event.power_variant === 'idle') {
				stopped = true
				power('Start').catch(reject)
			}
			if (event.power_variant === 'running' && stopped) resolve()
		})
	})
	socket.on('open', () => socket.send(JSON.stringify({ event: 'auth', jwt: token })))
	await restarted
	socket.close()

	expect((await reader?.read())?.value).toContain('protocol.reset')
	await reader?.cancel()
	expectRightAnswers()
})

/** The pages of the app, each with something it only shows once it has loaded. */
const PAGES = {
	'/': 'Cozy survival',
	'/browse/mod': 'Fabric API',
	'/project/sodium': 'Compatibility',
	'/project/sodium/versions': 'Date published',
	'/instance/survival': 'Mod Menu',
	'/instance/survival/files': 'options.txt',
	'/instance/survival/worlds': 'A public server',
	'/instance/survival/share': 'Invite friends',
	'/instance/survival/logs': 'receiving live logs',
	'/instance/modpack': 'Fabulously Optimized',
	'/skins': 'Default skins',
	'/screenshots': 'Cozy survival',
	'/user/ui-dev': 'A made-up account',
	'/hosting/manage/new': 'Setup server',
	'/hosting/manage/': 'Suspended server',
	'/hosting/manage/running': 'A made-up warning',
	'/hosting/manage/running/content': 'Lithium',
	'/hosting/manage/running/files': 'server.properties',
	'/hosting/manage/running/backups': 'Before the update',
	'/hosting/manage/running/access': 'ui-dev',
}

it('opens every page with its content, no error and nothing missing', async () => {
	const page = await browser.newPage({ viewport: { width: 1400, height: 850 } })
	const problems: Array<string> = []
	let current = '/'
	page.on('pageerror', (error) => problems.push(`${current}: ${error.message}`))
	page.on('response', (response) => {
		// Vite answers 504 for a library it has just prepared again, then reloads the page.
		const outdated = response.status() === 504 && !response.url().includes('/__dev/')
		if (response.status() >= 500 && !outdated) {
			problems.push(`${current}: ${response.status()} ${response.url()}`)
		}
	})
	await page.goto(server.origin, { waitUntil: 'commit' })
	for (const [path, content] of Object.entries(PAGES)) {
		current = path
		// Moves inside the app, as its links do. Loading it anew each time takes most of a minute.
		await page.evaluate((to) => {
			if (to === window.location.pathname) return
			window.history.pushState({}, '', to)
			window.dispatchEvent(new PopStateEvent('popstate', { state: {} }))
		}, path)
		await page
			.locator('.app-viewport')
			.getByText(content)
			.first()
			.waitFor()
			.catch(() => problems.push(`${path} never showed "${content}"`))
	}
	await page.close()
	expect(problems).toEqual([])
	expectRightAnswers()
})

it('still fits the seams of the page', async () => {
	const load = async (path: string) => (await fetch(server.origin + path)).text()
	const [page, codec, config, root] = await Promise.all([
		load('/'),
		load('/src/providers/setup/app-event-codec.ts'),
		load('/src/config.ts'),
		load('/src/App.vue'),
	])
	expect(page).toContain('bridge.ts')
	expect(page.indexOf('bridge.ts')).toBeLessThan(page.indexOf('/src/main.js'))
	expect(page).toContain('/src/main.js')
	expect(codec).toContain('decodeAppEvent = (event) => event')
	for (const [name, url] of Object.entries(apiVariables(server.origin))) {
		expect(config).toContain(`import.meta.env.${name}`)
		expect(config).toContain(url)
	}
	expect(root).toContain('plugin-http.ts')
})
