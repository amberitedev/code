// Runs a real Vite server in Node, outside any Effect.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodePath from 'node:path'

import { handoffFile } from '@rsfx/platform-tauri/vite'
import { createServer } from 'vite'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import { reloadTabsOnRestart } from './dev-tabs.ts'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

it('tells the tabs of the App that started again, once per start', async () => {
	const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'amberite-dev-tabs-'))
	cleanups.push(() => NodeFS.rmSync(root, { recursive: true, force: true }))
	const server = await createServer({
		root,
		configFile: false,
		logLevel: 'silent',
		plugins: [reloadTabsOnRestart()],
	})
	cleanups.push(() => server.close())
	const send = vi.spyOn(server.ws, 'send')
	await server.listen()
	const address = server.httpServer?.address()
	if (typeof address !== 'object' || address === null) throw new Error('The dev server has no port')
	const handoff = (host: string) => handoffFile(host, address.port)
	cleanups.push(() =>
		NodeFS.rmSync(NodePath.dirname(handoff('localhost')), { recursive: true, force: true }),
	)
	const start = (host: string, secret: string) =>
		NodeFS.writeFileSync(handoff(host), JSON.stringify({ port: 1, secret }))
	const told = () =>
		send.mock.calls.flatMap(([event, host]: ReadonlyArray<unknown>) =>
			event === 'amberite:app-restarted' ? [host] : [],
		)

	start('alice.localhost', 'first')
	await expect.poll(told).toEqual(['alice.localhost'])
	// Half a handoff reaches no tab: a page served now would get no secret at all.
	NodeFS.writeFileSync(handoff('bob.localhost'), '')
	start('alice.localhost', 'second')
	await expect.poll(told).toEqual(['alice.localhost', 'alice.localhost'])
	start('bob.localhost', 'third')
	await expect.poll(told).toEqual(['alice.localhost', 'alice.localhost', 'bob.localhost'])
})
