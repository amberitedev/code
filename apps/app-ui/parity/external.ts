// What the browser loads itself from outside hosts (fonts and images on Modrinth's CDN), fetched
// once per machine and replayed after, so both UIs draw the same bytes. Data comes from the world.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import type { BrowserContext } from 'playwright'

import { ORIGINS } from './fake/world.ts'

interface Recorded {
	readonly status: number
	readonly headers: Record<string, string>
	/** Base64. */
	readonly body: string
}

export interface ExternalCache {
	attach(context: BrowserContext): Promise<void>
}

/** Playwright hands over the decoded body, so these would describe bytes that are not there. */
const DROPPED_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding'])

export function externalCache(dir: string): ExternalCache {
	NodeFS.mkdirSync(dir, { recursive: true })
	return {
		async attach(context) {
			await context.route(
				(url) =>
					url.origin !== ORIGINS.page && (url.protocol === 'http:' || url.protocol === 'https:'),
				async (route) => {
					const request = route.request()
					// A file the App would serve from this computer, such as an instance's icon.
					if (new URL(request.url()).hostname.endsWith('.amberite.test')) {
						return route.fulfill({ status: 404 })
					}
					const key = NodeCrypto.createHash('sha256')
						.update(`${request.method()} ${request.url()}\n${request.postData() ?? ''}`)
						.digest('hex')
						.slice(0, 32)
					const file = NodePath.join(dir, `${key}.json`)
					let entry: Recorded | undefined
					try {
						entry = JSON.parse(NodeFS.readFileSync(file, 'utf8')) as Recorded
					} catch {}
					if (!entry) {
						// A failure is not recorded: the next run tries the network again.
						const response = await route.fetch({ maxRedirects: 0 }).catch(() => undefined)
						if (!response) return route.abort('failed')
						entry = {
							status: response.status(),
							headers: Object.fromEntries(
								Object.entries(response.headers()).filter(
									([name]) => !DROPPED_HEADERS.has(name.toLowerCase()),
								),
							),
							body: (await response.body()).toString('base64'),
						}
						NodeFS.writeFileSync(file, JSON.stringify(entry))
					}
					await route.fulfill({
						status: entry.status,
						headers: entry.headers,
						body: Buffer.from(entry.body, 'base64'),
					})
				},
			)
		},
	}
}
