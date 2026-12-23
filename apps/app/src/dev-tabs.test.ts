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
	const told: Array<unknown> = []
	let heard = Promise.withResolvers<void>()
	vi.spyOn(server.ws, 'send').mockImplementation((...[event, host]: ReadonlyArray<unknown>) => {
		if (event !== 'amberite:app-restarted') return
		told.push(host)
		heard.resolve()
	})
	await server.listen()
	const address = server.httpServer?.address()
	if (typeof address !== 'object' || address === null) throw new Error('The dev server has no port')
	const handoff = (host: string) => handoffFile(host, address.port)
	cleanups.push(() =>
		NodeFS.rmSync(NodePath.dirname(handoff('localhost')), { recursive: true, force: true }),
	)
	/** Writes the App's handoff as its start does, and waits until its tabs are told. */
	const start = (host: string, secret: string) => {
		heard = Promise.withResolvers()
		NodeFS.writeFileSync(handoff(host), JSON.stringify({ port: 1, secret }))
		return heard.promise
	}

	await start('alice.localhost', 'first')
	expect(told).toEqual(['alice.localhost'])
	// Half a handoff reaches no tab: a page served now would get no secret at all.
	NodeFS.writeFileSync(handoff('bob.localhost'), '')
	await start('alice.localhost', 'second')
	expect(told).toEqual(['alice.localhost', 'alice.localhost'])
	await start('bob.localhost', 'third')
	expect(told).toEqual(['alice.localhost', 'alice.localhost', 'bob.localhost'])
})
