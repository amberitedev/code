// The backend's RPCs as a fixture calls them: as an account, or as the dev runner.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import { BackendRpcs } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type Rpc, RpcClient, type RpcGroup, RpcSerialization } from 'effect/rpc'

import { type Account, type App, current, FixtureError, runtime, state } from './context.ts'

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>
type Tag = Rpcs['_tag']
type Payload<T extends Tag> = Rpc.PayloadConstructor<Rpc.ExtractTag<Rpcs, T>>
type Success<T extends Tag> = Rpc.Success<Rpc.ExtractTag<Rpcs, T>>

/** Calls `tag` as the account of `who`, which the backend creates on first use. */
export async function rpc<const T extends Tag>(
	who: Account | App,
	tag: T,
	payload: Payload<T>,
): Promise<Success<T>> {
	const { name } = who.kind === 'app' ? who.account : who
	const { session } = await backendSession(name)
	return send(tag, payload, { authorization: `Bearer ${session}` }, `as ${name}`)
}

/** Calls one of the dev runner's RPCs, which ask for its secret instead of an account. */
export function devRpc<const T extends 'Session' | 'Sql' | 'Outbox'>(
	tag: T,
	payload: Payload<T>,
): Promise<Success<T>> {
	const secret = NodePath.join(current().data, 'backend', 'dev-secret')
	const headers = { 'x-local-dev-secret': NodeFS.readFileSync(secret, 'utf8').trim() }
	return send(tag, payload, headers, 'for the dev runner')
}

/** A backend session for the account of that name, which the backend creates on first use. */
export async function backendSession(
	name: string,
): Promise<{ readonly session: string; readonly userId: string }> {
	const known = state.backendSessions.get(name)
	if (known) return known
	const { session, userId } = await devRpc('Session', { username: name })
	const made = { session, userId }
	state.backendSessions.set(name, made)
	return made
}

function send<T extends Tag>(
	tag: T,
	payload: Payload<T>,
	headers: Record<string, string>,
	who: string,
): Promise<Success<T>> {
	const protocol = RpcClient.layerProtocolHttp({
		url: `${runtime().urls.backend}/rpc`,
		transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
	}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]))
	return Effect.runPromise(
		Effect.flatMap(
			RpcClient.make(BackendRpcs, { flatten: true }),
			// The client's type for one tag does not resolve while `T` is generic. No schema of the
			// contract needs a service.
			(client) =>
				(client as (tag: T, payload: Payload<T>) => Effect.Effect<Success<T>, Failure>)(
					tag,
					payload,
				),
		).pipe(
			Effect.scoped,
			Effect.provide(protocol),
			Effect.mapError(
				(error) =>
					new FixtureError({ message: `${tag} on the backend ${who} failed: ${describe(error)}` }),
			),
		),
	)
}

/** What a call fails with: the contract's tagged errors, or the transport's. */
type Failure = { readonly _tag: string; readonly message: string }

/** A tagged error as `Tag (message)`. */
function describe(error: Failure): string {
	return error._tag === 'RpcClientError' ? error.message : `${error._tag} (${error.message})`
}
