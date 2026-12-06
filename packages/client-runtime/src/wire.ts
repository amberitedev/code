import type { Endpoint } from '@amberite/contracts/protocol'
import { type Context, Effect, Schema } from 'effect'

import {
	ApiCallError,
	type CallOptions,
	type ContractClient,
	type InputOf,
	type ResponseOf,
} from './contract.ts'
import { Cores } from './cores.ts'

/**
 * A contract type as a Schema, for Effect UI's queries and messages. The wire's types come from
 * Rust and are trusted as they arrive, so nothing is decoded twice. It encodes as itself.
 */
export const wire = <T>() => Schema.declare((_: unknown): _ is T => true) // oxlint-disable-line no-unused-vars

/**
 * The `Query.Service` or `Command.Service` options of a call to `endpoint`: args `{ input }`, its
 * response, and `ApiCallError`. Add `staleTime` for a query.
 *
 * ```ts
 * class GetBoot extends Query.Service<GetBoot>()('app/GetBoot', {
 *   ...endpoint(boot.getBoot),
 *   staleTime: 'Infinity',
 * }) {
 *   static readonly layer = this.toLayer(callOn(Local, boot.getBoot))
 * }
 * // queries: { boot: { query: GetBoot, args: () => ({ input: {} }) } }
 *
 * class RemoveFriend extends Command.Service<RemoveFriend>()('social/RemoveFriend', {
 *   ...endpoint(social.RemoveFriend),
 *   invalidates: () => [ListFriends],
 * }) {
 *   static readonly layer = this.toLayer(callOn(Backend, social.RemoveFriend))
 * }
 * // update: $.run(RemoveFriend.make({ input: { params: { id } } }).pipe(Command.match({ ... })))
 * ```
 */
export const endpoint = <E extends Endpoint>(route: E) => ({
	args: { input: wire<InputOf<E>>().annotate({ identifier: name(route) }) },
	success: wire<ResponseOf<E>>(),
	error: ApiCallError,
})

/** `endpoint` on a listed Core: args `{ coreId, input }`. Its layer is `callOnCore`. */
export const coreEndpoint = <E extends Endpoint>(route: E) => ({
	args: { coreId: Schema.String, input: wire<InputOf<E>>().annotate({ identifier: name(route) }) },
	success: wire<ResponseOf<E>>(),
	error: ApiCallError,
})

/** The fetcher or Command body of `endpoint(e)`: calls `e` on the `host` service. */
export const callOn = <Id, E extends Endpoint>(
	host: Context.Key<Id, ContractClient>,
	endpoint: E,
	options?: CallOptions,
) =>
	Effect.map(
		host,
		(client) =>
			({ input }: { readonly input: InputOf<E> }) =>
				(client.call as Call<E>)(endpoint, input, options),
	)

/** The fetcher or Command body of `coreEndpoint(e)`. */
export const callOnCore = <E extends Endpoint>(endpoint: E, options?: CallOptions) =>
	Effect.map(
		Cores,
		(cores) =>
			({ coreId, input }: { readonly coreId: string; readonly input: InputOf<E> }) =>
				(cores.routes(coreId).call as Call<E>)(endpoint, input, options),
	)

/** How a route's input shows in logs and DevTools. */
const name = (route: Endpoint) => `${route.method} ${route.path}`

/** `call` with the input given: TypeScript cannot spread an optional input of a generic route. */
type Call<E extends Endpoint> = (
	endpoint: E,
	input: InputOf<E>,
	options?: CallOptions,
) => Effect.Effect<ResponseOf<E>, ApiCallError>
