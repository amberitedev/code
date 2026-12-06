// Answers for every host outside this machine (Modrinth's API and CDN), recorded on first use and
// replayed after, so both UIs see the same data and a run does not depend on the network.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import type { BrowserContext } from 'playwright'

interface Recorded {
	readonly status: number
	readonly headers: Record<string, string>
	/** Base64. */
	readonly body: string
}

export interface ExternalCache {
	attach(context: BrowserContext): Promise<void>
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|[a-z0-9-]+\.localhost)(:\d+)?\//
/** Playwright hands over the decoded body, so these would describe bytes that are not there. */
const DROPPED_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding'])

export function externalCache(dir: string): ExternalCache {
	NodeFS.mkdirSync(dir, { recursive: true })
	return {
		async attach(context) {
			await context.route(
				(url) => !LOCAL.test(url.href) && (url.protocol === 'http:' || url.protocol === 'https:'),
				async (route) => {
					const request = route.request()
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
