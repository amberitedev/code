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
	attach(
		context: BrowserContext,
		appOrigin: string,
		replace: ReadonlyArray<readonly [string, string]>,
	): Promise<void>
	/** Hosts answered from the network this run, which a second run replays. */
	readonly recorded: Set<string>
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|[a-z0-9-]+\.localhost)(:\d+)?\//

export function externalCache(dir: string): ExternalCache {
	NodeFS.mkdirSync(dir, { recursive: true })
	const recorded = new Set<string>()
	return {
		recorded,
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
						try {
							const response = await route.fetch({ maxRedirects: 0 })
							entry = {
								status: response.status(),
								headers: response.headers(),
								body: (await response.body()).toString('base64'),
							}
						} catch {
							// Unreachable from here: recorded as a failure, which replays as one.
							entry = { status: 0, headers: {}, body: '' }
						}
						NodeFS.writeFileSync(file, JSON.stringify(entry))
						recorded.add(new URL(request.url()).host)
					}
					if (entry.status === 0) return route.abort('failed')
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
