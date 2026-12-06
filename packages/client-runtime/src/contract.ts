import type { BodyKind, Endpoint, ErrorCode } from '@amberite/contracts/protocol'
import { Effect, Schema } from 'effect'

/**
 * A call to a server we own failed. Switch on `code`; `description` is ready to show. `status` is
 * 0 when no HTTP answer explains it, such as a call that was never answered.
 */
export class ApiCallError extends Schema.TaggedError<ApiCallError>()('ApiCallError', {
	status: Schema.Number,
	// An unknown code is passed on as is; Rust reads it as `unknown`.
	code: Schema.declare((_: unknown): _ is ErrorCode => typeof _ === 'string'),
	description: Schema.String,
}) {
	static of(status: number, code: ErrorCode, description: string): ApiCallError {
		return new ApiCallError({ status, code, description })
	}
}

export interface UploadProgress {
	loaded: number
	total: number
	/** 0 to 1. */
	progress: number
}

/** What a client hands its transport's `fetch`. */
export type TransportInit = RequestInit & {
	/** Set only on a call that asked for upload progress. `fetchWithProgress` reports it. */
	onUploadProgress?: (progress: UploadProgress) => void
}

export type Fetch = (url: string, init: TransportInit) => Promise<Response>

/** Where a `ContractClient` sends its calls, and what each call carries. */
export interface Transport {
	readonly base: Effect.Effect<string, ApiCallError>
	/** Given the route, so a transport can leave out credentials or attach a fresh ticket. */
	readonly headers: (endpoint: Endpoint) => Effect.Effect<Record<string, string>, ApiCallError>
	readonly fetch: Fetch
	/** Milliseconds a call without a file body waits for its answer. None when undefined. */
	readonly timeout?: (endpoint: Endpoint) => number | undefined
	/** Given the request as it is sent once, sends it again for an answer the transport can fix. */
	readonly resend?: (
		send: Effect.Effect<Response, ApiCallError>,
	) => Effect.Effect<Response, ApiCallError>
}

export interface CallOptions {
	/** Milliseconds to wait for the answer, in place of the transport's. */
	readonly timeout?: number
	/** Reports the body as it is sent (see `fetchWithProgress`). */
	readonly onUploadProgress?: (progress: UploadProgress) => void
}

type TypesOf<E> =
	E extends Endpoint<infer P, infer Q, infer B, infer R>
		? { params: P; query: Q; body: B; response: R }
		: never

export type ParamsOf<E extends Endpoint> = TypesOf<E>['params']
export type QueryOf<E extends Endpoint> = TypesOf<E>['query']
export type BodyOf<E extends Endpoint> = TypesOf<E>['body']
export type ResponseOf<E extends Endpoint> = TypesOf<E>['response']

/** Rust's `()` arrives as `null` and an empty body as `void`: neither is passed. */
type Slot<K extends string, T> = [T] extends [null | void]
	? { readonly [_ in K]?: undefined }
	: { readonly [_ in K]: T }

export type InputOf<E extends Endpoint> = Slot<'params', ParamsOf<E>> &
	Slot<'query', QueryOf<E>> &
	Slot<'body', BodyOf<E>>

/** What a route's URL is made of. */
export type LocationOf<E extends Endpoint> = Slot<'params', ParamsOf<E>> & Slot<'query', QueryOf<E>>

/** An input with nothing required may be left out. */
type Args<I, O = never> = {} extends I ? [input?: I, options?: O] : [input: I, options?: O]

export type Input = { readonly params?: unknown; readonly query?: unknown; readonly body?: unknown }

/**
 * The routes of one server, typed by their generated `Endpoint`s. A call fails with the route's
 * own error, or `network_error` with status 0, and is aborted when its fiber is interrupted.
 */
export interface ContractClient {
	readonly call: <E extends Endpoint>(
		endpoint: E,
		...args: Args<InputOf<E>, CallOptions>
	) => Effect.Effect<ResponseOf<E>, ApiCallError>
	/** The route's URL, for an `<img>` or a link. */
	readonly url: <E extends Endpoint>(
		endpoint: E,
		...location: Args<LocationOf<E>>
	) => Effect.Effect<string, ApiCallError>
}

export const makeClient = (transport: Transport): ContractClient => ({
	call: <E extends Endpoint>(endpoint: E, ...[input, options]: Args<InputOf<E>, CallOptions>) =>
		send(transport, endpoint, input ?? {}, options ?? {}) as Effect.Effect<
			ResponseOf<E>,
			ApiCallError
		>,
	url: (endpoint, ...[location]) =>
		Effect.map(transport.base, (base) => trimBase(base) + target(endpoint, location ?? {})),
})

const send = (transport: Transport, endpoint: Endpoint, input: Input, options: CallOptions) =>
	Effect.gen(function* () {
		const base = trimBase(yield* transport.base)
		const headers = { ...(yield* transport.headers(endpoint)) }
		let body: BodyInit | undefined
		if (endpoint.body === 'json') {
			headers['Content-Type'] = 'application/json'
			body = JSON.stringify(input.body)
		} else if (
			(endpoint.body === 'raw' || endpoint.body === 'stream') &&
			input.body instanceof Blob
		) {
			headers['Content-Type'] = input.body.type || 'application/octet-stream'
			body = input.body
		}
		const url = base + target(endpoint, input)
		const { onUploadProgress } = options
		const once = attempt((signal) =>
			transport.fetch(url, {
				method: endpoint.method,
				headers,
				body: body ?? null,
				signal,
				...(onUploadProgress ? { onUploadProgress } : {}),
			}),
		)
		const request = Effect.gen(function* () {
			const response = yield* transport.resend ? transport.resend(once) : once
			if (!response.ok)
				return yield* Effect.flatMap(
					attempt(() => decodeError(response)),
					Effect.fail,
				)
			return yield* attempt(async () => read(response, endpoint.response))
		})
		// A file can take any time to send, so only a timeout asked for limits it.
		const timeout =
			options.timeout ?? (body instanceof Blob ? undefined : transport.timeout?.(endpoint))
		if (timeout === undefined) return yield* request
		return yield* Effect.timeoutOrElse(request, {
			duration: timeout,
			orElse: () =>
				Effect.fail(
					ApiCallError.of(0, 'network_error', `No answer within ${timeout / 1000} seconds`),
				),
		})
	})

/** A promise's failure as a call's: what fetch rejects with when no answer came is `network_error`. */
const attempt = <A>(run: (signal: AbortSignal) => Promise<A>) =>
	Effect.tryPromise({ try: run, catch: (error) => error }).pipe(
		Effect.catch((error) =>
			error instanceof TypeError
				? Effect.fail(ApiCallError.of(0, 'network_error', error.message))
				: Effect.die(error),
		),
	)

/**
 * `fetch`, but sent with `XMLHttpRequest` when `init.onUploadProgress` is set, since fetch cannot
 * report an upload's progress.
 */
export const fetchWithProgress: Fetch = (url, init) => {
	const { onUploadProgress, ...rest } = init
	if (!onUploadProgress) return fetch(url, rest)
	return new Promise((resolve, reject) => {
		const aborted = () => new DOMException('The upload was aborted', 'AbortError')
		if (init.signal?.aborted) return reject(aborted())
		const xhr = new XMLHttpRequest()
		xhr.open(init.method ?? 'GET', url)
		xhr.responseType = 'blob'
		new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value))
		xhr.upload.onprogress = (event) => {
			if (!event.lengthComputable) return
			onUploadProgress({
				loaded: event.loaded,
				total: event.total,
				progress: event.total > 0 ? event.loaded / event.total : 1,
			})
		}
		xhr.onload = () => {
			const empty = [101, 204, 205, 304].includes(xhr.status)
			resolve(
				new Response(empty ? null : (xhr.response as Blob), {
					status: xhr.status,
					statusText: xhr.statusText,
					headers: responseHeaders(xhr.getAllResponseHeaders()),
				}),
			)
		}
		xhr.onerror = () => reject(new TypeError('The upload failed'))
		xhr.onabort = () => reject(aborted())
		init.signal?.addEventListener('abort', () => xhr.abort(), { once: true })
		xhr.send((init.body ?? null) as XMLHttpRequestBodyInit | null)
	})
}

function responseHeaders(raw: string): Headers {
	const headers = new Headers()
	for (const line of raw.trim().split(/[\r\n]+/)) {
		const colon = line.indexOf(':')
		if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
	}
	return headers
}

function read(response: Response, kind: BodyKind): unknown {
	switch (kind) {
		case 'json':
			return response.json()
		case 'raw':
			return response.blob()
		case 'stream':
			return response
		case 'empty':
			return undefined
		case 'upgrade':
			throw new Error('A socket route is opened, not called')
	}
}

export function trimBase(base: string): string {
	return base.replace(/\/+$/, '')
}

/** The route's path with its params filled in, and its query. */
export function target(endpoint: Endpoint, { params, query }: Input): string {
	return fillPath(endpoint.path, params) + search(query)
}

/** Fills each `{name}` (or `{*name}`, which keeps its slashes) from `params`. */
function fillPath(path: string, params: unknown): string {
	return path.replace(/\{(\*?)(\w+)\}/g, (_, wildcard: string, name: string) => {
		const value = isRecord(params) ? params[name] : undefined
		if (typeof value !== 'string' && typeof value !== 'number') {
			throw new Error(`${path} has no value for ${name}`)
		}
		const pieces = wildcard ? String(value).split('/') : [String(value)]
		// URL parsers resolve dot segments, even percent-encoded ones.
		if (pieces.some((piece) => piece === '' || piece === '.' || piece === '..')) {
			throw new Error(`${JSON.stringify(value)} is not a valid ${name} for ${path}`)
		}
		return pieces.map(encodeURIComponent).join('/')
	})
}

function search(query: unknown): string {
	if (!isRecord(query)) return ''
	const params = new URLSearchParams()
	for (const [key, value] of Object.entries(query)) {
		if (value !== undefined && value !== null) params.append(key, String(value))
	}
	const text = params.toString()
	return text ? `?${text}` : ''
}

async function decodeError(response: Response): Promise<ApiCallError> {
	const text = await response.text()
	const body = parseJson(text)
	if (isRecord(body) && typeof body.error === 'string' && typeof body.description === 'string') {
		return ApiCallError.of(response.status, body.error as ErrorCode, body.description)
	}
	return ApiCallError.of(response.status, 'unknown', text || `HTTP ${response.status}`)
}

/** Whether `response` is the error `code` with `status`, read from a clone. */
export async function answered(
	response: Response,
	status: number,
	code: ErrorCode,
): Promise<boolean> {
	if (response.status !== status) return false
	const body: unknown = await response
		.clone()
		.json()
		.catch(() => undefined)
	return isRecord(body) && body.error === code
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}
