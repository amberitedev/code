// A Vite plugin runs in Node, outside any Effect.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFS from 'node:fs'
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodePath from 'node:path'

import { handoffFile } from '@rsfx/platform-tauri/vite'
import type { Plugin } from 'vite'

/** The secret in a handoff file, or undefined while the App is still writing it. */
const handedOff = (file: string): string | undefined => {
	try {
		return String(JSON.parse(NodeFS.readFileSync(file, 'utf8')).secret)
	} catch {
		return undefined
	}
}

/**
 * Tells the dev tabs of an App that it started again. A tab holds the secret its page was served
 * with, and each start of the App makes a new one, so the tab reloads to get it (`main.ts`).
 */
export const reloadTabsOnRestart = (): Plugin => ({
	name: 'amberite-reload-tabs-on-restart',
	apply: 'serve',
	configureServer: (server) => {
		const told = new Map<string, string>()
		server.httpServer?.once('listening', () => {
			const address = server.httpServer?.address()
			if (typeof address !== 'object' || address === null) return
			const folder = NodePath.dirname(handoffFile('localhost', address.port))
			// The first App to start makes it otherwise, after this looks for it.
			NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 })
			// Vite's own watcher misses a handoff written while it still scans the folder.
			const watcher = NodeFS.watch(folder, (_event, file) => {
				if (file === null) return
				const hostname = NodePath.basename(file, '.json')
				const secret = handedOff(NodePath.join(folder, file))
				// One write can arrive as several events, the first before the file has its content.
				if (secret === undefined || told.get(hostname) === secret) return
				told.set(hostname, secret)
				server.ws.send('amberite:app-restarted', hostname)
			})
			server.httpServer?.once('close', () => watcher.close())
		})
	},
})
