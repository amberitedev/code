import { Effect, Queue, Stream } from 'effect'

/**
 * The stream of a `Query.StreamService` that a socket keeps current, where the old App called
 * `setQueryData` from an event handler: `fetch`, then fold each event into the latest value with
 * `step`. It listens before it fetches, so an event sent during the fetch is applied after it,
 * not lost. A step may fetch again (an event that means "refetch") or invalidate another query.
 *
 * ```ts
 * class ListServers extends Query.StreamService<ListServers>()('servers/ListServers', {
 *   success: wire<ServerList>(),
 *   error: ApiCallError,
 *   tags: [ServersTag],
 * }) {
 *   static readonly layer = this.toLayer(
 *     Effect.map(Cores, (cores) => () =>
 *       followEvents(cores.servers, powerStates(cores), (list, { server, state }) =>
 *         Effect.succeed(withPower(list, server, state)),
 *       ),
 *     ),
 *   )
 * }
 * ```
 */
export const followEvents = <A, E, R, Event, R2, E3 = never, R3 = never>(
	fetch: Effect.Effect<A, E, R>,
	events: Stream.Stream<Event, never, R2>,
	step: (current: A, event: Event) => Effect.Effect<A, E3, R3>,
): Stream.Stream<A, E | E3, R | R2 | R3> =>
	Stream.unwrap(
		Effect.gen(function* () {
			const queue = yield* Queue.unbounded<Event>()
			yield* Stream.runForEach(events, (event) => Queue.offer(queue, event)).pipe(
				Effect.forkScoped({ startImmediately: true }),
			)
			const first = yield* fetch
			return Stream.fromQueue(queue).pipe(Stream.scanEffect(() => first, step))
		}),
	)
