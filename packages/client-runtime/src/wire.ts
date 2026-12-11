import type { Endpoint } from '@amberite/contracts/protocol'
import { ApiCallError } from '@amberite/shared/errors'
import { type Context, Duration, Effect, Schedule, Schema } from 'effect'

import { type CallOptions, type ContractClient, type InputOf, type ResponseOf } from './contract.ts'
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
 *   static readonly layer = this.toLayer(queryOn(Local, boot.getBoot))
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

/**
 * The Command body of `endpoint(e)`: calls `e` on the `host` service once. A query's fetcher is
 * `queryOn`, which retries.
 */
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

/** The Command body of `coreEndpoint(e)`. A query's fetcher is `queryOnCore`. */
export const callOnCore = <E extends Endpoint>(endpoint: E, options?: CallOptions) =>
	Effect.map(
		Cores,
		(cores) =>
			({ coreId, input }: { readonly coreId: string; readonly input: InputOf<E> }) =>
				(cores.routes(coreId).call as Call<E>)(endpoint, input, options),
	)

/** Whether and how often a query's fetch is tried again after it fails. */
export interface QueryCallOptions extends CallOptions {
	/** Tries after the first, or `false` for none. 3 by default, as in vue-query. */
	readonly retry?: number | false
}

/**
 * Tries a query's fetch again as vue-query did by default: 3 more times, 1, 2 and 4 seconds apart
 * (`min(1000 * 2 ** n, 30_000)`). The query cache never retries, so the old App's queries keep
 * their retries here. Commands are not retried, as vue-query's mutations were not.
 */
export const retryQuery =
	(retry: number | false = 3) =>
	<A, E, R>(fetch: Effect.Effect<A, E, R>) =>
		retry === false || retry <= 0
			? fetch
			: Effect.retry(fetch, {
					times: retry,
					schedule: Schedule.exponential('1 second').pipe(
						Schedule.modifyDelay(({ duration }) =>
							Effect.succeed(Duration.min(duration, Duration.seconds(30))),
						),
					),
				})

/**
 * The fetcher of a `Query.Service` made with `endpoint(e)`: `callOn` with vue-query's retries.
 * Pass `{ retry: false }` where the old query set `retry: false`.
 */
export const queryOn = <Id, E extends Endpoint>(
	host: Context.Key<Id, ContractClient>,
	endpoint: E,
	{ retry, ...options }: QueryCallOptions = {},
) =>
	Effect.map(
		callOn(host, endpoint, options),
		(call) => (args: { readonly input: InputOf<E> }) => retryQuery(retry)(call(args)),
	)

/** The fetcher of a `Query.Service` made with `coreEndpoint(e)`: `callOnCore` with retries. */
export const queryOnCore = <E extends Endpoint>(
	endpoint: E,
	{ retry, ...options }: QueryCallOptions = {},
) =>
	Effect.map(
		callOnCore(endpoint, options),
		(call) => (args: { readonly coreId: string; readonly input: InputOf<E> }) =>
			retryQuery(retry)(call(args)),
	)

/**
 * A Command body from an Effect function that needs services, such as the App's helpers, which
 * need `Local`. The services are taken once when the layer builds, as `callOn` takes its host.
 *
 * ```ts
 * class KillProcess extends Command.Service<KillProcess>()('instances/KillProcess', {
 *   args: { uuid: Schema.String },
 *   error: ApiCallError,
 * }) {
 *   static readonly layer = this.toLayer(withServices(({ uuid }) => kill(uuid)))
 * }
 * ```
 */
export const withServices = <Args extends ReadonlyArray<unknown>, A, E, R>(
	body: (...args: Args) => Effect.Effect<A, E, R>,
) =>
	Effect.map(
		Effect.context<R>(),
		(context) =>
			(...args: Args) =>
				Effect.provide(body(...args), context),
	)

/** How a route's input shows in logs and DevTools. */
const name = (route: Endpoint) => `${route.method} ${route.path}`

/** `call` with the input given: TypeScript cannot spread an optional input of a generic route. */
type Call<E extends Endpoint> = (
	endpoint: E,
	input: InputOf<E>,
	options?: CallOptions,
) => Effect.Effect<ResponseOf<E>, ApiCallError>
