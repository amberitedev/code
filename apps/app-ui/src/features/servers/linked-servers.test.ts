import type { ListedCore } from '@amberite/contracts/backend'
import type { Server, ServerPower, Topic } from '@amberite/contracts/core'
import { Cores, type CoresShape, type CoreStreamEvent } from '@amberite/client-runtime/cores'
import type { Events, PayloadOf } from '@amberite/client-runtime/events'
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Query } from 'effect/ui'
import { expect, it } from 'vite-plus/test'

import { ListServers, NO_CORE_SOCKETS, type ServerList, WatchCores } from './linked-servers.ts'

const CORE = { id: 'core', name: 'Core' } as ListedCore

const server = (server_id: string, power_state: ServerPower = 'stopped') =>
	({ server_id, name: server_id, power_state }) as Server

/** One Core's event socket: what a test sends reaches whoever listens at the time. */
function socket() {
	const listeners = new Set<(event: CoreStreamEvent) => void>()
	const statusListeners = new Set<(open: boolean) => void>()
	const state = { open: true, topics: [] as Topic[] }
	const subscribed = Deferred.makeUnsafe<void>()
	/** Someone listens for changes of power, so one sent now is heard. */
	const listening = Deferred.makeUnsafe<void>()
	const listen = <A>(add: (emit: (a: A) => void) => () => void) =>
		Stream.callback<A>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => add((a) => void Queue.offerUnsafe(queue, a))),
				(stop) => Effect.sync(stop),
			),
		)
	const onEvent = (emit: (event: CoreStreamEvent) => void) => {
		listeners.add(emit)
		return () => void listeners.delete(emit)
	}
	const events: Events<CoreStreamEvent, Topic> = {
		all: listen(onEvent),
		on: <Type extends CoreStreamEvent['type']>(type: Type) =>
			listen<PayloadOf<CoreStreamEvent, Type>>((emit) => {
				const stop = onEvent((event) => {
					if (event.type === type && 'payload' in event)
						emit(event.payload as PayloadOf<CoreStreamEvent, Type>)
				})
				if (type === 'power_state') Deferred.doneUnsafe(listening, Effect.void)
				return stop
			}),
		status: listen<boolean>((emit) => {
			emit(state.open)
			statusListeners.add(emit)
			return () => void statusListeners.delete(emit)
		}),
		ready: () => Effect.void,
		subscribe: (topic) =>
			Effect.acquireRelease(
				Effect.sync(() => state.topics.push(topic)).pipe(
					Effect.andThen(Deferred.succeed(subscribed, undefined)),
				),
				() => Effect.sync(() => state.topics.splice(state.topics.indexOf(topic), 1)),
			).pipe(Effect.asVoid),
	}
	return {
		state,
		events,
		subscribed,
		listening,
		send: (event: CoreStreamEvent) => Effect.sync(() => listeners.forEach((emit) => emit(event))),
		setOpen: (open: boolean) =>
			Effect.sync(() => {
				state.open = open
				statusListeners.forEach((emit) => emit(open))
			}),
	}
}

/** The account with `CORE`, whose server list is `list` and counts its fetches. */
const setup = Effect.sync(() => {
	const core = socket()
	const backend = { list: { servers: [server('a')], offline_cores: [] } as ServerList, fetches: 0 }
	const unused = Effect.die('not used by these tests')
	const cores: CoresShape = {
		list: Effect.succeed([CORE]),
		servers: Effect.sync(() => {
			backend.fetches++
			return { servers: [...backend.list.servers], offline_cores: [...backend.list.offline_cores] }
		}),
		events: () => core.events,
		routes: () => {
			throw new Error('not used by these tests')
		},
		find: () => unused,
		coreOf: () => unused,
		serverRoutes: () => unused,
		url: () => unused,
		reconnect: () => unused,
		ticket: () => unused,
		ensureSession: () => unused,
		signIn: () => unused,
		signOut: () => unused,
		revoke: () => unused,
		op: () => unused,
		downloadUrl: () => unused,
		joinNet: (listed) => listed.net,
	}
	const layer = Layer.mergeAll(ListServers.layer, WatchCores.layer).pipe(
		Layer.provide(Layer.succeed(Cores, cores)),
		Layer.provideMerge(Query.layer()),
	)
	/** Waits until the list holds these servers and power states. */
	const holds = (expected: ReadonlyArray<Server>) =>
		ListServers.changes({}).pipe(
			Stream.filter(
				(result) =>
					AsyncResult.isSuccess(result) &&
					JSON.stringify(result.value.servers) === JSON.stringify(expected),
			),
			Stream.runHead,
		)
	return { core, backend, layer, holds }
})

it('applies a change of power as it comes, and reads the list again once after a burst of changes', () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const { core, backend, layer, holds } = yield* setup
			yield* Effect.gen(function* () {
				const watching = yield* Effect.forkChild(Stream.runDrain(ListServers.changes({})))
				yield* Deferred.await(core.subscribed)
				yield* Deferred.await(core.listening)
				yield* holds([server('a')])

				yield* core.send({ type: 'power_state', payload: { server: 'a', state: 'running' } })
				yield* holds([server('a', 'running')])
				expect(backend.fetches).toBe(1)

				backend.list = { servers: [server('a', 'running'), server('b')], offline_cores: [] }
				for (const changed of ['a', 'b', 'a']) {
					yield* core.send({ type: 'server_changed', payload: { server: changed } })
				}
				yield* holds([server('a', 'running'), server('b')])
				expect(backend.fetches).toBe(2)
				// Only the list holds the Core's `servers` topic, so the socket subscribes it once.
				expect(core.state.topics).toEqual([{ type: 'servers' }])
				yield* Fiber.interrupt(watching)
			}).pipe(Effect.provide(layer))
		}),
	))

it('marks a Core whose socket drops, and reads the list again when it opens', () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const { core, backend, layer, holds } = yield* setup
			yield* Effect.gen(function* () {
				const watching = yield* Effect.forkChild(Stream.runDrain(ListServers.changes({})))
				const sockets = (expected: typeof NO_CORE_SOCKETS) =>
					WatchCores.changes({}).pipe(
						Stream.filter(
							(result) =>
								AsyncResult.isSuccess(result) &&
								JSON.stringify(result.value) === JSON.stringify(expected),
						),
						Stream.runHead,
					)
				yield* Deferred.await(core.subscribed)
				yield* holds([server('a')])
				yield* sockets({ watched: ['core'], closed: [] })

				yield* core.setOpen(false)
				yield* sockets({ watched: ['core'], closed: ['core'] })

				backend.list = { servers: [server('a'), server('b')], offline_cores: [] }
				yield* core.setOpen(true)
				yield* sockets({ watched: ['core'], closed: [] })
				yield* holds([server('a'), server('b')])
				expect(backend.fetches).toBe(2)
				yield* Fiber.interrupt(watching)
			}).pipe(Effect.provide(layer))
		}),
	))
