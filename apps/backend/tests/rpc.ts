import { AccountRpcs, CoreRpcs, PublicRpcs } from '@amberite/contracts/schema/backend'
import { Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { type RpcClientError, type RpcGroup, RpcClient, RpcSerialization } from 'effect/rpc'

// The client a program written with Effect calls the backend with, for `rpc.api.test.mjs`.

export { Effect }

const Calls = PublicRpcs.merge(AccountRpcs, CoreRpcs)

export type Client = RpcClient.RpcClient<RpcGroup.Rpcs<typeof Calls>, RpcClientError.RpcClientError>

const protocol = (batch: boolean) =>
	RpcClient.layerProtocolHttp({
		url: 'http://local.test/rpc',
		...(batch ? { batch: { window: 1 } } : {}),
	}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]))

/**
 * Runs `program` with a client of the backend `fetch` reaches. With `batch`, calls made within a
 * millisecond of each other go in one request, as a batching client sends them.
 */
export const withClient = <A, E>(
	fetch: typeof globalThis.fetch,
	program: (client: Client) => Effect.Effect<A, E>,
	{ batch = false } = {},
) =>
	Effect.runPromise(
		Effect.flatMap(RpcClient.make(Calls), program).pipe(
			Effect.scoped,
			Effect.provide(protocol(batch)),
			Effect.provideService(FetchHttpClient.Fetch, fetch),
		),
	)
