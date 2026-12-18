// One typed endpoint on an App's local API, and the requests every program of the stack takes.

import * as NodeHttp from 'node:http'
import * as NodeHttps from 'node:https'
import type { Endpoint } from '@amberite/contracts/protocol'

import { type App, current, FixtureError, runtime, state } from './context.ts'

/**
 * Calls `endpoint` on an App's local API, the way its own frontend reaches it, and returns what
 * it answers. An error answer throws with the App's own message.
 */
export async function call<P, Q, B, R>(
	who: App,
	endpoint: Endpoint<P, Q, B, R>,
	params?: NoInfer<P> | null,
	body?: NoInfer<B>,
	query?: NoInfer<Q> | null,
): Promise<R> {
	const route = endpoint.path.replace(/\{(\w+)\}/g, (_, key: string) => {
		const value = (params as Record<string, unknown> | null | undefined)?.[key]
		if (value === undefined || value === null) {
			throw new FixtureError({
				message: `${endpoint.method} ${endpoint.path} needs \`${key}\` in its params.`,
			})
		}
		return encodeURIComponent(String(value))
	})
	const search = query
		? `?${new URLSearchParams(Object.entries(query).map(([key, value]): [string, string] => [key, String(value)]))}`
		: ''
	await restartIfPatched(`app:${who.index}`)
	const target = { base: appUrl(who), headers: {}, name: `${who.name}'s App` }
	const answer = await send(`${target.base}${route}${search}`, {
		method: endpoint.method,
		headers: target.headers,
		body:
			endpoint.body === 'json'
				? JSON.stringify(body ?? null)
				: body instanceof Blob
					? Buffer.from(await body.arrayBuffer())
					: undefined,
	})
	if (answer.status >= 400) {
		throw new FixtureError({
			message: `${endpoint.method} ${route} on ${target.name} answered ${answer.status}: ${describe(answer.text)}`,
		})
	}
	return (endpoint.response === 'json' && answer.text ? JSON.parse(answer.text) : undefined) as R
}

/** The program's `error` code and description, or its raw answer when it sent neither. */
function describe(text: string): string {
	try {
		const { error, description } = JSON.parse(text) as { error?: string; description?: string }
		if (error) return description ? `${error} (${description})` : error
	} catch {
		// Not JSON.
	}
	return text.slice(0, 400) || 'no body'
}

/** The App's local API base, which its tab URL carries. */
function appUrl(app: Pick<App, 'index' | 'name'>): string {
	const tabUrl = runtime().apps.find((entry) => entry.index === app.index)?.tabUrl
	const base = tabUrl && new URLSearchParams(new URL(tabUrl).hash.slice(1)).get('local')
	if (!base)
		throw new FixtureError({ message: `${app.name}'s App is not part of the running stack.` })
	return base
}

export function coreUrl(index: number): string {
	const url = runtime().cores.find((entry) => entry.index === index)?.url
	if (!url) throw new FixtureError({ message: `Core ${index} is not part of the running stack.` })
	return url
}

/**
 * Restarts a Core or App whose rows a fixture wrote while it ran, so it never answers from what it
 * read before. See `patch`.
 */
export function restartIfPatched(label: string): Promise<void> {
	// Calls made at the same time wait on the one restart rather than reaching the old process.
	const pending = restarts.get(label)
	if (pending) return pending
	if (!state.dirty.delete(label)) return Promise.resolve()
	const attempt = restart(label)
		.catch((error: unknown) => {
			state.dirty.add(label)
			throw error
		})
		.finally(() => restarts.delete(label))
	restarts.set(label, attempt)
	return attempt
}

const restarts = new Map<string, Promise<void>>()

/** Restarts one program through the dev runner, which answers once it answers again. */
async function restart(label: string): Promise<void> {
	if ((await current().restart(label)) !== 'running') {
		throw new FixtureError({ message: `${label} did not start again.` })
	}
}

/** Stops one program through the dev runner, such as a Core that is to be offline. */
export async function stop(label: string): Promise<void> {
	const program = await current().stop(label)
	if (program !== 'stopped')
		throw new FixtureError({ message: `${label} is ${program}, not stopped.` })
}

/** Whether the backend or an App answers on its API. */
export async function answers(label: string): Promise<boolean> {
	const [kind, index] = label.split(':')
	const url =
		kind === 'backend'
			? `${runtime().urls.backend}/`
			: `${appUrl({ index: Number(index), name: label })}/health`
	try {
		const answer = await send(url, { method: 'GET', headers: {} })
		return kind === 'backend' || answer.status < 400
	} catch {
		return false
	}
}

/** One request. A Core serves its own certificate, which only the App pins, so it is not checked. */
export async function send(
	url: string,
	init: {
		readonly method: string
		readonly headers: Record<string, string>
		/** JSON, or the bytes of a `stream` body. */
		readonly body?: string | Buffer
		/** How long the connection may sit idle. Two minutes when left out. */
		readonly idleMs?: number
	},
): Promise<{ readonly status: number; readonly text: string }> {
	const response = await open(url, init)
	const chunks: Buffer[] = []
	for await (const chunk of response) chunks.push(chunk as Buffer)
	return { status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }
}

/** `send`'s request, answered once the headers arrive, for a caller that reads the body as it comes. */
export function open(
	url: string,
	init: Parameters<typeof send>[1],
): Promise<NodeHttp.IncomingMessage> {
	return new Promise((resolve, reject) => {
		const target = new URL(url)
		const headers =
			init.body === undefined
				? init.headers
				: {
						...init.headers,
						'content-type':
							typeof init.body === 'string' ? 'application/json' : 'application/octet-stream',
					}
		const options = { method: init.method, headers, timeout: init.idleMs ?? 120_000 }
		const request =
			target.protocol === 'https:'
				? NodeHttps.request(target, { ...options, rejectUnauthorized: false })
				: NodeHttp.request(target, options)
		request.once('timeout', () => request.destroy(new Error(`${init.method} ${url} timed out`)))
		request.once('error', reject)
		request.once('response', resolve)
		request.end(init.body)
	})
}
