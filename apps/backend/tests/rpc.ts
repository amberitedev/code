import { BackendRpcs } from '@amberite/contracts/backend'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import { FetchHttpClient } from 'effect/http'
import { type RpcClientError, type RpcGroup, RpcClient, RpcSerialization } from 'effect/rpc'

// The client the API tests call the backend with: the contract's own, over the real endpoint.

export { Cause, Effect, Exit }
export { MAX_PROOFS, PUSH_BATCH_FILES } from '@amberite/contracts/limits'

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>
export type Client = RpcClient.RpcClient<Rpcs, RpcClientError.RpcClientError>

const protocol = (url: string, batch: boolean) =>
	RpcClient.layerProtocolHttp({
		url,
		...(batch ? { batch: { window: 1 } } : {}),
	}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]))

/**
 * Runs `program` with a client of the backend `fetch` reaches at `url`. With `batch`, calls made
 * within a millisecond of each other go in one request, as a batching client sends them.
 */
export const withClient = <A, E>(
	fetch: typeof globalThis.fetch,
	program: (client: Client) => Effect.Effect<A, E>,
	{ batch = false, url = 'http://localhost/rpc' } = {},
) =>
	Effect.runPromiseExit(
		Effect.flatMap(RpcClient.make(BackendRpcs), program).pipe(
			Effect.scoped,
			Effect.provide(protocol(url, batch)),
			Effect.provideService(FetchHttpClient.Fetch, fetch),
		),
	)

type Payload<Tag extends Rpcs['_tag']> = Parameters<Client[Tag]>[0]
type Success<Tag extends Rpcs['_tag']> = Effect.Success<ReturnType<Client[Tag]>>

/**
 * Makes the call `tag` to the backend at `url`, one request, sent with `token` as its bearer and any other `headers`.
 * Resolves with the answer; rejects with the contract error (`{ _tag, message }`) or the defect.
 */
export const caller =
	(fetch: typeof globalThis.fetch, url = 'http://localhost/rpc') =>
	async <Tag extends Rpcs['_tag']>(
		tag: Tag,
		payload: Payload<Tag>,
		{ token, headers = {} }: { token?: string; headers?: Record<string, string> } = {},
	): Promise<Success<Tag>> => {
		const exit = await withClient(
			fetch,
			(client) => {
				// Indexing the client by a generic tag gives a union of every call's method; this one is
				// the call `tag` names, which takes `payload`.
				const method = client[tag] as (
					payload: Payload<Tag>,
					options: { headers: Record<string, string> },
				) => Effect.Effect<Success<Tag>, Effect.Error<ReturnType<Client[Tag]>>>
				return method(payload, {
					headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
				})
			},
			{ url },
		)
		if (Exit.isSuccess(exit)) return exit.value
		throw Cause.squash(exit.cause)
	}
