// Runs in the page before the App's code. Answers every request the App makes to Amberite and to
// outside hosts from the world, on the page's (virtual) clock, and logs each one as the wire.
// Bundled into one script by `bundle.ts`.

import type { ApiError } from '@amberite/contracts/protocol'

import { type Host, match } from './routes.ts'
import { ORIGINS, type World } from './world.ts'

export interface WireCall {
	readonly method: string
	readonly url: string
	readonly body?: string
}

interface FakeApi {
	/** Every request and socket message since the last call. */
	takeWire(): Array<WireCall>
	/** Requests the world has no answer for. Each one fails the capture. */
	takeProblems(): Array<string>
}

declare global {
	interface Window {
		__fake: FakeApi
	}
}

/** Any answer, as the runtime reads it: the world's types are for whoever writes one. */
interface LooseAnswer {
	readonly core?: number
	readonly params?: unknown
	readonly query?: unknown
	readonly body?: unknown
	readonly answer?: unknown
	readonly status?: number
	readonly error?: ApiError
}

interface Located {
	readonly host: Host
	readonly core?: number
	readonly rest: string
}

/** Which fake host a URL is on, and the rest of it after that host's base. */
export function locate(url: string): Located | undefined {
	if (url.startsWith(`${ORIGINS.local}/`)) {
		return { host: 'local', rest: url.slice(ORIGINS.local.length) }
	}
	if (url.startsWith(ORIGINS.cores)) {
		const [, index, rest] = /^(\d+)(\/.*)$/.exec(url.slice(ORIGINS.cores.length)) ?? []
		if (index !== undefined && rest !== undefined)
			return { host: 'core', core: Number(index), rest }
	}
	if (url.startsWith(`${ORIGINS.backend}/`)) {
		return { host: 'backend', rest: url.slice(ORIGINS.backend.length) }
	}
	return undefined
}

/** JSON with every object's keys sorted, so equal values print equal. */
export function canonical(value: unknown): string {
	return JSON.stringify(value, (_, v: unknown) =>
		typeof v === 'object' && v !== null && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
			: v,
	)
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return text
	}
}

/** Whether every value `expected` names equals `actual`'s, as the URL carries it. */
function sameStrings(expected: unknown, actual: Record<string, string>): boolean {
	if (expected === undefined) return true
	const entries = typeof expected === 'object' && expected !== null ? Object.entries(expected) : []
	return (
		entries.length === Object.keys(actual).length &&
		entries.every(([key, value]) => actual[key] === String(value))
	)
}

export function installFake(world: World): void {
	const answers: Readonly<Record<string, ReadonlyArray<LooseAnswer> | undefined>> = world.answers
	const wire: Array<WireCall> = []
	const problems: Array<string> = []
	const realFetch = window.fetch.bind(window)
	// Looked up on each call: Playwright's clock replaces timers after this script runs.
	const later = (run: () => void) => window.setTimeout(run, 0)
	const json = (status: number, value: unknown) =>
		new Response(value === undefined ? null : JSON.stringify(value), {
			status,
			headers: { 'content-type': 'application/json' },
		})

	const unhandled = (what: string) => {
		problems.push(`no fake answer: ${what}`)
		return json(501, { error: 'unknown', description: `The fake has no answer for ${what}` })
	}

	const respond = (method: string, url: string, body: string | undefined): Response => {
		const located = locate(url)
		if (!located) {
			const external = world.external[`${method} ${url}`]
			if (!external) return unhandled(`${method} ${url}`)
			return new Response(external.body, {
				status: external.status,
				headers: { 'content-type': external.type },
			})
		}
		const found = match(located.host, method, located.rest)
		if (!found) {
			// The backend also answers Modrinth's own API, which the contracts do not declare.
			const external = world.external[`${method} ${url}`]
			if (external) {
				return new Response(external.body, {
					status: external.status,
					headers: { 'content-type': external.type },
				})
			}
			return unhandled(`${method} ${url} (no such route)`)
		}
		const sent = body === undefined ? undefined : canonical(parse(body))
		const answer = answers[found.route.key]?.find(
			(a) =>
				a.core === located.core &&
				sameStrings(a.params, found.params) &&
				sameStrings(a.query, found.query) &&
				(a.body === undefined || canonical(a.body) === sent),
		)
		if (!answer) {
			return unhandled(
				`${found.route.key} ${canonical({ core: located.core, params: found.params, query: found.query, body: body === undefined ? undefined : parse(body) })}`,
			)
		}
		if (answer.error) return json(answer.status ?? 500, answer.error)
		return json(200, answer.answer)
	}

	window.fetch = (input, init) => {
		const url = input instanceof Request ? input.url : String(input)
		if (url.startsWith(ORIGINS.page) || !/^https?:/.test(url)) return realFetch(input, init)
		const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
		const body = typeof init?.body === 'string' ? init.body : undefined
		if (init?.body !== undefined && init.body !== null && body === undefined) {
			problems.push(`a request body the fake cannot read: ${method} ${url}`)
		}
		wire.push({ method, url, ...(body === undefined ? {} : { body: canonical(parse(body)) }) })
		const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
		return new Promise((resolve, reject) => {
			const aborted = () => reject(new DOMException('The request was aborted', 'AbortError'))
			if (signal?.aborted) return aborted()
			signal?.addEventListener('abort', aborted, { once: true })
			later(() => {
				signal?.removeEventListener('abort', aborted)
				const response = respond(method, url, body)
				Object.defineProperty(response, 'url', { value: url })
				resolve(response)
			})
		})
	}

	const openXhr = XMLHttpRequest.prototype.open
	XMLHttpRequest.prototype.open = function (
		this: XMLHttpRequest,
		method: string,
		url: string | URL,
		async: boolean = true,
		username?: string | null,
		password?: string | null,
	) {
		if (!String(url).startsWith(ORIGINS.page)) {
			problems.push(`an upload the fake cannot answer yet: ${String(url)}`)
		}
		openXhr.call(this, method, url, async, username, password)
	}

	class FakeSocket extends EventTarget {
		static readonly CONNECTING = 0
		static readonly OPEN = 1
		static readonly CLOSING = 2
		static readonly CLOSED = 3
		readonly CONNECTING = 0
		readonly OPEN = 1
		readonly CLOSING = 2
		readonly CLOSED = 3
		readyState = 0
		binaryType: BinaryType = 'blob'
		readonly bufferedAmount = 0
		readonly extensions = ''
		readonly protocol = ''
		onopen: ((event: Event) => void) | null = null
		onmessage: ((event: MessageEvent) => void) | null = null
		onclose: ((event: CloseEvent) => void) | null = null
		onerror: ((event: Event) => void) | null = null
		readonly url: string
		private readonly located: Located

		constructor(url: string, located: Located) {
			super()
			this.url = url
			this.located = located
			later(() => {
				if (this.readyState !== 0) return
				this.readyState = 1
				const open = new Event('open')
				this.dispatchEvent(open)
				this.onopen?.(open)
				// The App's socket starts every listener off with where its engine is.
				if (this.located.host === 'local') for (const event of world.appEvents) this.deliver(event)
			})
		}

		send(data: string): void {
			wire.push({ method: 'WS', url: this.url, body: canonical(parse(data)) })
			const message = parse(data)
			if (this.located.core === undefined || typeof message !== 'object' || message === null) return
			if (!('type' in message) || message.type !== 'subscribe' || !('topic' in message)) return
			const topic = canonical(message.topic)
			const script = world.coreEvents[this.located.core]?.find((t) => canonical(t.topic) === topic)
			later(() => {
				for (const event of script?.send ?? []) this.deliver(event)
			})
		}

		close(code = 1000, reason = ''): void {
			if (this.readyState === 3) return
			this.readyState = 3
			later(() => {
				const event = new CloseEvent('close', { code, reason, wasClean: true })
				this.dispatchEvent(event)
				this.onclose?.(event)
			})
		}

		private deliver(event: unknown): void {
			if (this.readyState !== 1) return
			const message = new MessageEvent('message', { data: JSON.stringify(event) })
			this.dispatchEvent(message)
			this.onmessage?.(message)
		}
	}

	window.WebSocket = new Proxy(window.WebSocket, {
		construct(target, args: ConstructorParameters<typeof WebSocket>) {
			const url = String(args[0])
			const located = locate(url.replace(/^ws/, 'http'))
			if (!located) return Reflect.construct(target, args)
			return new FakeSocket(url, located)
		},
	})

	window.__fake = {
		takeWire: () => wire.splice(0),
		takeProblems: () => problems.splice(0),
	}
}
