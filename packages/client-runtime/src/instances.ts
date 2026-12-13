import { type ListedCore, SharedInstanceSummary } from '@amberite/contracts/backend'
import { Instance } from '@amberite/contracts/engine'
import { LiveMap } from '@rsfx/effect'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as PubSub from 'effect/PubSub'
import * as Queue from 'effect/Queue'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { Backend } from './backend.ts'
import { Cores } from './core.ts'
import { Engine } from './engine.ts'
import { Session } from './session.ts'

/** Where an instance lives: this machine, or one of the account's Cores. */
export const Where = Schema.TaggedUnion({
	Local: {},
	Core: { coreId: Schema.String, name: Schema.String },
})
export type Where = typeof Where.Type

/** One card of the instance list: an instance somewhere, or a share to install. */
export const InstanceListRow = Schema.TaggedUnion({
	Instance: { where: Where, instance: Instance },
	/** A share the account can install and nothing listed follows yet. */
	Install: { share: SharedInstanceSummary },
})
export type InstanceListRow = typeof InstanceListRow.Type

/** How long a source that failed or dropped waits before it watches again. */
const RETRY_AFTER = '5 seconds'

type Rows = ReadonlyMap<string, Instance>

/** What the account's backend says, as of the latest fetch that answered. */
type Account = {
	readonly cores: ReadonlyArray<ListedCore>
	readonly shares: ReadonlyArray<SharedInstanceSummary>
}

type Event =
	/** A change to this machine's instances (`coreId` null) or a Core's. */
	| {
			readonly _tag: 'Changed'
			readonly coreId: string | null
			readonly change: LiveMap.Change<Instance, string>
	  }
	| ({ readonly _tag: 'Account' } & Account)

type State = Account & { readonly local: Rows; readonly onCores: ReadonlyMap<string, Rows> }

const idOf = (instance: Instance) => instance.id

const step = (state: State, event: Event): State => {
	if (event._tag === 'Account') {
		const listed = new Set(event.cores.map((core) => core.id))
		return {
			...state,
			cores: event.cores,
			shares: event.shares,
			onCores: new Map([...state.onCores].filter(([coreId]) => listed.has(coreId))),
		}
	}
	const { coreId, change } = event
	if (coreId === null) return { ...state, local: LiveMap.applyChange(state.local, change, idOf) }
	// A late change from a Core that is no longer listed.
	if (!state.cores.some((core) => core.id === coreId)) return state
	const rows = LiveMap.applyChange(state.onCores.get(coreId) ?? new Map(), change, idOf)
	return { ...state, onCores: new Map(state.onCores).set(coreId, rows) }
}

const rowsOf = (state: State): ReadonlyArray<InstanceListRow> => {
	const instances: Array<InstanceListRow & { _tag: 'Instance' }> = [
		...Array.from(state.local.values(), (instance) => ({
			_tag: 'Instance' as const,
			where: { _tag: 'Local' as const },
			instance,
		})),
		...state.cores.flatMap((core) =>
			Array.from(state.onCores.get(core.id)?.values() ?? [], (instance) => ({
				_tag: 'Instance' as const,
				where: { _tag: 'Core' as const, coreId: core.id, name: core.name },
				instance,
			})),
		),
	]
	const followed = new Set(instances.flatMap(({ instance }) => instance.sharedInstance?.id ?? []))
	return [
		...instances,
		...state.shares
			.filter((share) => !followed.has(share.id))
			.map((share) => ({ _tag: 'Install' as const, share })),
	]
}

/**
 * The one instance list a screen shows: this machine's instances, each of the account's Cores'
 * instances, and the shares the account can install but nothing listed follows.
 */
export class InstanceList extends Context.Service<
	InstanceList,
	{
		/**
		 * Every row, whole, after each change. Each source is watched live; one that fails or drops
		 * takes only its own rows out, and watches again with a fresh copy. The Cores and the
		 * shares are fetched once per subscriber, again on sign-in and on `refresh`.
		 */
		readonly rows: Stream.Stream<ReadonlyArray<InstanceListRow>>
		/** Fetches the Cores and the shares again, after this App changed them. */
		readonly refresh: Effect.Effect<void>
	}
>()('@amberite/client-runtime/instances/InstanceList') {
	static readonly layer = Layer.effect(
		InstanceList,
		Effect.gen(function* () {
			const engine = yield* Engine
			const cores = yield* Cores
			const backend = yield* Backend
			const session = yield* Session
			const refreshes = yield* PubSub.unbounded<void>()

			/** A backend list, retried while the transport fails. None when it cannot be read. */
			const fetchList = <A, E extends { readonly _tag: string }>(
				what: string,
				call: Effect.Effect<ReadonlyArray<A>, E>,
			) =>
				call.pipe(
					Effect.retry({
						while: (error) => error._tag === 'RpcClientError',
						schedule: Schedule.exponential('1 second'),
						times: 3,
					}),
					Effect.asSome,
					Effect.catchCause((cause) =>
						Effect.as(Effect.logWarning(`Could not list ${what}`, cause), Option.none()),
					),
				)

			/** The account now. A list that could not be read stays as it was. */
			const fetchAccount = Effect.fn('InstanceList.fetchAccount')(function* (previous: Account) {
				if ((yield* SubscriptionRef.get(session.token)) === null) return { cores: [], shares: [] }
				const [listedCores, shares] = yield* Effect.all(
					[
						fetchList('Cores', backend.ListCores()),
						fetchList('shares', backend.ListSharedInstances()),
					],
					{ concurrency: 'unbounded' },
				)
				return {
					cores: Option.getOrElse(listedCores, () => previous.cores),
					shares: Option.getOrElse(shares, () => previous.shares),
				}
			})

			const rows = Stream.unwrap(
				Effect.gen(function* () {
					const events = yield* Queue.unbounded<Event>()
					const changed = (coreId: string | null) => (change: LiveMap.Change<Instance, string>) =>
						Queue.offer(events, { _tag: 'Changed', coreId, change })

					/** Follows one source's list: on a failure or an end its rows leave, then it retries. */
					const follow = <E, R>(
						coreId: string | null,
						watch: Stream.Stream<LiveMap.Change<Instance, string>, E, R>,
					) =>
						Stream.runForEach(watch, changed(coreId)).pipe(
							Effect.catchCause((cause) =>
								Effect.logWarning(`Lost the instances of ${coreId ?? 'this machine'}`, cause),
							),
							Effect.andThen(changed(coreId)({ _tag: 'Snapshot', rows: [] })),
							Effect.andThen(Effect.sleep(RETRY_AFTER)),
							Effect.forever,
						)

					yield* Effect.forkScoped(follow(null, engine.WatchInstances()), {
						startImmediately: true,
					})

					const watches = yield* FiberMap.make<string>()
					let account: Account = { cores: [], shares: [] }
					/** Stops watching unlisted Cores before the fold drops them, and starts new ones after. */
					const apply = Effect.fn('InstanceList.apply')(function* (next: Account) {
						account = next
						const listed = new Set(next.cores.map((core) => core.id))
						for (const [coreId] of Array.from(watches))
							if (!listed.has(coreId)) yield* FiberMap.remove(watches, coreId)
						yield* Queue.offer(events, { _tag: 'Account', ...next })
						for (const { id } of next.cores)
							if (!(yield* FiberMap.has(watches, id)))
								yield* FiberMap.run(
									watches,
									id,
									follow(
										id,
										Stream.unwrap(Effect.map(cores.client(id), (core) => core.WatchInstances())),
									),
								)
					})
					yield* Stream.merge(
						SubscriptionRef.changes(session.token),
						Stream.fromPubSub(refreshes),
					).pipe(
						Stream.switchMap(() => Stream.fromEffect(fetchAccount(account))),
						Stream.runForEach(apply),
						Effect.forkScoped({ startImmediately: true }),
					)

					return Stream.fromQueue(events).pipe(
						Stream.mapAccum(
							(): State => ({ cores: [], shares: [], local: new Map(), onCores: new Map() }),
							(state, event) => {
								const next = step(state, event)
								return [next, [rowsOf(next)]] as const
							},
						),
					)
				}),
			)

			return InstanceList.of({
				rows,
				refresh: PubSub.publish(refreshes, undefined).pipe(Effect.asVoid),
			})
		}),
	)
}
