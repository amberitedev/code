import { AccountRpcs, PublicRpcs } from '@amberite/contracts/schema/backend'
import { Context, Effect, Layer, SubscriptionRef } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { Session } from './session.ts'

/** The calls the App makes to our backend: the public ones and a signed-in account's. */
export const BackendRpcs = PublicRpcs.merge(AccountRpcs)

/**
 * Our account backend: accounts, friends, shares and the Core list, as an RPC client.
 *
 * ```ts
 * const backend = yield* Backend
 * const users = yield* backend.SearchUsers({ query: 'ilai' })
 * ```
 */
export class Backend extends Context.Service<
	Backend,
	RpcClient.FromGroup<typeof BackendRpcs, RpcClientError.RpcClientError>
>()('client-runtime/Backend') {
	/**
	 * The backend at `url`, over HTTP: one call per request, as the backend wants. Each call
	 * carries the `Session`'s token. Needs an `HttpClient`, which the desktop gets from Rust.
	 */
	static readonly layer = (url: string) =>
		Layer.effect(Backend, RpcClient.make(BackendRpcs)).pipe(
			Layer.provide(
				Layer.unwrap(
					Effect.map(Session, ({ token }) =>
						RpcClient.layerProtocolHttp({
							url: `${url.replace(/\/$/, '')}/rpc`,
							transformClient: HttpClient.mapRequestEffect((request) =>
								Effect.map(SubscriptionRef.get(token), (token) =>
									token === null ? request : HttpClientRequest.bearerToken(request, token),
								),
							),
						}),
					),
				),
			),
			Layer.provide(RpcSerialization.layerJson),
		)
}
