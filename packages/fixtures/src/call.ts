// The requests every program of the stack takes, and restarting or stopping one.

import * as NodeFS from 'node:fs'
import * as NodeHttp from 'node:http'
import * as NodeHttps from 'node:https'
import { handoffFile } from '@rsfx/platform-tauri/vite'

import { current, FixtureError, runtime, state } from './context.ts'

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

/** Whether the backend answers on its API, or an App on the dev server rsfx runs beside it. */
export async function answers(label: string): Promise<boolean> {
	const [kind, index] = label.split(':')
	try {
		const url = kind === 'backend' ? `${runtime().urls.backend}/` : appDevServer(Number(index))
		await send(url, { method: 'GET', headers: {} })
		return true
	} catch {
		return false
	}
}

/** The dev server an App handed its tabs, by the handoff file its tab URL names. */
function appDevServer(index: number): string {
	const tabUrl = runtime().apps.find((entry) => entry.index === index)?.tabUrl
	if (!tabUrl) throw new FixtureError({ message: `App ${index} is not part of the running stack.` })
	const page = new URL(tabUrl)
	const handoff: { readonly port: number } = JSON.parse(
		NodeFS.readFileSync(handoffFile(page.hostname, Number(page.port)), 'utf8'),
	)
	return `http://127.0.0.1:${handoff.port}/`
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
