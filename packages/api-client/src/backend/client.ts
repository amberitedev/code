import { type BackendError, BackendRpcs, Paths } from '@amberite/contracts/backend'
import type { ErrorCode } from '@amberite/contracts/protocol'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Predicate from 'effect/Predicate'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type Rpc, RpcClient, type RpcGroup, RpcSerialization } from 'effect/rpc'

import { ApiCallError } from '../contracts/errors'
import { snakeKey } from './case'

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>
type BackendTag = Rpcs['_tag']
type BackendPayload<Tag extends BackendTag> = Rpc.PayloadConstructor<Rpc.ExtractTag<Rpcs, Tag>>
export type BackendSuccess<Tag extends BackendTag> = Rpc.Success<Rpc.ExtractTag<Rpcs, Tag>>
type ErrorTag = BackendError['_tag']

/**
 * The HTTP status each error carries as an `ApiCallError`, as the backend's REST answered it.
 * `NotMember` is 401: a share's pages read that as access revoked.
 */
const STATUS = {
	InvalidInput: 400,
	UsernameTaken: 400,
	InvalidCredentials: 401,
	NotMember: 401,
	Forbidden: 403,
	AccountLocked: 403,
	NotFound: 404,
	WrongCode: 404,
	Conflict: 409,
	AlreadySignedIn: 409,
	PushInFlight: 409,
	CodeExpired: 410,
	CoreRemoved: 410,
	LimitReached: 413,
	RateLimited: 429,
	Unavailable: 503,
	NoStorage: 503,
} as const satisfies Record<ErrorTag, number>

interface BackendConfig {
	/** The backend's origin. Calls go to its `/rpc`. */
	readonly url: string
	readonly fetch: typeof globalThis.fetch
	/** The account's session, which every call sends. */
	readonly session: () => Promise<string | undefined>
	/** Sent with every call, such as the `User-Agent`. */
	readonly headers?: () => Promise<Record<string, string>>
}

type Args<Tag extends BackendTag> = [BackendPayload<Tag>] extends [void]
	? [payload?: undefined]
	: [payload: BackendPayload<Tag>]

/**
 * The backend's RPCs, called the way the rest of this client is: a call resolves with the
 * camelCase answer or rejects with an `ApiCallError` whose code is the error's tag in snake_case.
 * Each call is its own HTTP request; the backend refuses a batch.
 */
export class Backend {
	constructor(private readonly config: BackendConfig) {}

	get url(): string {
		return this.config.url
	}

	call<const Tag extends BackendTag>(tag: Tag, ...[payload]: Args<Tag>) {
		const { config } = this
		const call = Effect.gen(function* () {
			const headers = { ...(yield* Effect.promise(async () => (await config.headers?.()) ?? {})) }
			const session = yield* Effect.promise(config.session)
			if (session) headers.authorization = `Bearer ${session}`
			// The headers are this call's, so each call has a client of its own.
			return yield* Effect.flatMap(
				RpcClient.make(BackendRpcs, { flatten: true }),
				// The client's type for one tag does not resolve while `Tag` is generic. No schema
				// of the contract needs a service.
				(client) =>
					client(tag, payload as BackendPayload<Tag>) as Effect.Effect<
						BackendSuccess<Tag>,
						unknown
					>,
			).pipe(Effect.scoped, Effect.provide(protocol(config, headers)))
		})
		return Effect.runPromise(call.pipe(Effect.mapError(apiCallError)))
	}
}

const protocol = (config: BackendConfig, headers: Record<string, string>) =>
	RpcClient.layerProtocolHttp({
		url: `${config.url.replace(/\/+$/, '')}${Paths.rpc}`,
		transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
	}).pipe(
		Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]),
		Layer.provide(Layer.succeed(FetchHttpClient.Fetch, config.fetch)),
	)

/** A failed call as the error upstream's pages read: `{ error, description }` and a status. */
function apiCallError(error: unknown) {
	if (Predicate.isTagged(error, 'RpcClientError'))
		return new ApiCallError(0, 'network_error', errorMessage(error))
	if (isBackendError(error))
		return new ApiCallError(
			STATUS[error._tag],
			// Not every tag is a Rust `ErrorCode`; an unknown code is passed on as is.
			snakeKey(error._tag).slice(1) as ErrorCode,
			error.message,
		)
	return new ApiCallError(0, 'unknown', errorMessage(error))
}

function isBackendError(error: unknown): error is BackendError {
	return (
		Predicate.hasProperty(error, '_tag') &&
		typeof error._tag === 'string' &&
		error._tag in STATUS &&
		Predicate.hasProperty(error, 'message') &&
		typeof error.message === 'string'
	)
}

function errorMessage(error: unknown) {
	return Predicate.hasProperty(error, 'message') && typeof error.message === 'string'
		? error.message
		: String(error)
}
