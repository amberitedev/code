import * as Schema from 'effect/Schema'

import type { Auth, BodyKind, Method } from './protocol'

/** A schema the wire decodes with no services. */
export type Wire = Schema.Codec<unknown, unknown>

/** A body of raw bytes, sent and read as a `Blob`. */
export const Raw = { kind: 'raw' } as const
/** Bytes streamed without buffering: sent as a `Blob`, read as the `Response` itself. */
export const Stream = { kind: 'stream' } as const

/** A WebSocket: the caller receives `receive` messages and sends `send` ones. */
export interface Socket<R extends Wire = Wire, S extends Wire = Wire> {
	readonly kind: 'upgrade'
	readonly receive: R
	readonly send: S
}
export const Socket = <R extends Wire, S extends Wire>(receive: R, send: S): Socket<R, S> => ({
	kind: 'upgrade',
	receive,
	send,
})

type RequestBody = Wire | typeof Raw | typeof Stream
type ResponseBody = Wire | typeof Raw | typeof Stream | Socket

interface Options {
	readonly auth: Auth
	/** The `{name}` segments of the path. */
	readonly params?: Wire
	readonly query?: Wire
	/** JSON when a schema; none is an empty body. */
	readonly body?: RequestBody
	/** JSON when a schema; none is an empty response. */
	readonly response?: ResponseBody
	/** Confirmed by the user before it runs, such as a delete. */
	readonly dangerous?: boolean
	/** Has no deadline, such as an install. */
	readonly untimed?: boolean
}

type KindOf<B> = B extends { readonly kind: infer K }
	? K
	: [B] extends [undefined]
		? 'empty'
		: 'json'

type TypeOr<S, Missing> = S extends Wire ? S['Type'] : Missing

type RequestType<B> = B extends typeof Raw | typeof Stream ? Blob : TypeOr<B, void>

type ResponseType<B> =
	B extends Socket<infer R, infer S>
		? { receive: R['Type']; send: S['Type'] }
		: B extends typeof Raw
			? Blob
			: B extends typeof Stream
				? Response
				: TypeOr<B, void>

/**
 * A route. `method` to `response` are what the generated `Endpoint` holds, so a value fits where
 * that is expected. `schemas` checks what crosses the wire; `_types` carries the decoded types.
 */
export interface Endpoint<O extends Options = Options> {
	readonly method: Method
	readonly path: string
	readonly auth: O['auth']
	readonly dangerous: boolean
	readonly untimed: boolean
	readonly body: KindOf<O['body']>
	readonly response: KindOf<O['response']>
	readonly schemas: Pick<O, 'params' | 'query' | 'body' | 'response'>
	readonly _types?: {
		params: TypeOr<O['params'], null>
		query: TypeOr<O['query'], null>
		body: RequestType<O['body']>
		response: ResponseType<O['response']>
	}
}

/** The types an endpoint carries, by part. */
export type TypesOf<E extends Endpoint> = NonNullable<E['_types']>

const kindOf = (body: RequestBody | ResponseBody | undefined): BodyKind =>
	body === undefined ? 'empty' : Schema.isSchema(body) ? 'json' : body.kind

export const endpoint = <const O extends Options>(
	method: Method,
	path: string,
	options: O,
): Endpoint<O> =>
	({
		method,
		path,
		auth: options.auth,
		dangerous: options.dangerous ?? false,
		untimed: options.untimed ?? false,
		body: kindOf(options.body),
		response: kindOf(options.response),
		schemas: {
			params: options.params,
			query: options.query,
			body: options.body,
			response: options.response,
		},
	}) as Endpoint<O>
