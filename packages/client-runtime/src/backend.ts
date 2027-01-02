import { AccountRpcs, PublicRpcs } from '@amberite/contracts/backend'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { explaining } from './calls.ts'
import { Session } from './session.ts'

/** The calls the App makes to our backend: the public ones and a signed-in account's. */
export const BackendRpcs = PublicRpcs.merge(AccountRpcs)

/** Our account backend: accounts, friends, shares and the Core list, as an RPC client. */
export class Backend extends Context.Service<
	Backend,
	RpcClient.FromGroup<typeof BackendRpcs, RpcClientError.RpcClientError>
>()('@amberite/client-runtime/backend') {
	/**
	 * The backend at `url`, over HTTP: one call per request, as the backend wants. Each call
	 * carries the `Session`'s token. Needs an `HttpClient`, which the desktop gets from Rust.
	 */
	static readonly layer = (url: string) =>
		Layer.effect(
			Backend,
			Effect.map(RpcClient.make(BackendRpcs), (client) => explaining('backend', client)),
		).pipe(
			Layer.provide(
				Layer.unwrap(
					Effect.map(Session, ({ signedIn }) =>
						RpcClient.layerProtocolHttp({
							url: `${url.replace(/\/$/, '')}/rpc`,
							transformClient: HttpClient.mapRequestEffect((request) =>
								Effect.map(SubscriptionRef.get(signedIn), (signedIn) =>
									signedIn === null
										? request
										: HttpClientRequest.bearerToken(request, signedIn.token),
								),
							),
						}),
					),
				),
			),
			Layer.provide(RpcSerialization.layerJson),
		)
}
