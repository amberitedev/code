import { type ListedCore, SharedInstanceSummary } from '@amberite/contracts/backend'
import { Instance } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as PubSub from 'effect/PubSub'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Query } from 'effect/ui'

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
	/**
	 * An instance of a Core that is off or not yet answering, as the App last saw it.
	 * PORT: the mod count and last status, once the Core streams them with the server pages.
	 */
	LastSeen: { where: Where.cases.Core, instance: Instance },
	/** A share the account can install and nothing listed follows yet. */
	Install: { share: SharedInstanceSummary },
})
export type InstanceListRow = typeof InstanceListRow.Type

/** How long a source that failed or dropped waits before it watches again. */
const RETRY_AFTER = '5 seconds'

/** A Core whose watch failed or ended. */
export class CoreOffline extends Schema.TaggedError<CoreOffline>()('CoreOffline', {
	coreId: Schema.String,
}) {}

/**
 * A Core's instances, following its watch. `QueryPersistence` saves them, so a later start shows
 * them while the Core answers, and a Core that drops keeps them as the failure's `previousSuccess`.
 */
export class CoreInstances extends Query.StreamService<CoreInstances>()('instances/CoreInstances', {
	args: { coreId: Schema.String },
	success: Schema.Array(Instance),
	error: CoreOffline,
	persist: true,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			return ({ coreId }: { readonly coreId: string }) =>
				Stream.unwrap(Effect.map(cores.client(coreId), (core) => core.WatchInstances())).pipe(
					// An end is a drop too: only a failure keeps the rows and leaves the entry to retry.
					Stream.concat(Stream.fail(new CoreOffline({ coreId }))),
					Stream.catchCause((cause) =>
						Stream.fromEffect(
							Effect.andThen(
								Effect.logWarning(`Lost the instances of Core ${coreId}`, cause),
								Effect.fail(new CoreOffline({ coreId })),
							),
						),
					),
				)
		}),
	)
}

/** What the account's backend says, as of the latest fetch that answered. */
type Account = {
	readonly cores: ReadonlyArray<ListedCore>
	readonly shares: ReadonlyArray<SharedInstanceSummary>
}

type Event =
	/** This machine's instances, whole. */
	| { readonly _tag: 'Local'; readonly instances: ReadonlyArray<Instance> }
	/** This machine's watch failed or ended: its rows are gone until it answers again. */
	| { readonly _tag: 'Dropped' }
	| {
			readonly _tag: 'Core'
			readonly coreId: string
			readonly result: AsyncResult.AsyncResult<ReadonlyArray<Instance>, CoreOffline>
	  }
	| ({ readonly _tag: 'Account' } & Account)

/** A Core's rows: live while it answers, otherwise as last seen. */
type CoreRows = { readonly live: boolean; readonly instances: ReadonlyArray<Instance> }

type State = Account & {
	readonly local: ReadonlyArray<Instance>
	readonly onCores: ReadonlyMap<string, CoreRows>
}

const step = (state: State, event: Event): State => {
	switch (event._tag) {
		case 'Account': {
			const listed = new Set(event.cores.map((core) => core.id))
			return {
				...state,
				cores: event.cores,
				shares: event.shares,
				onCores: new Map([...state.onCores].filter(([coreId]) => listed.has(coreId))),
			}
		}
		case 'Local':
			return { ...state, local: event.instances }
		case 'Dropped':
			return { ...state, local: [] }
		case 'Core': {
			// A late result from a Core that is no longer listed.
			if (!state.cores.some((core) => core.id === event.coreId)) return state
			const onCores = new Map(state.onCores)
			const instances = AsyncResult.value(event.result)
			if (Option.isSome(instances))
				onCores.set(event.coreId, {
					// A restored entry is a Success that waits for the Core's first answer.
					live: AsyncResult.isSuccess(event.result) && !event.result.waiting,
					instances: instances.value,
				})
			else onCores.delete(event.coreId)
			return { ...state, onCores }
		}
	}
}

const rowsOf = (state: State): ReadonlyArray<InstanceListRow> => {
	const instances: Array<InstanceListRow & { _tag: 'Instance' }> = [
		...state.local.map((instance) => ({
			_tag: 'Instance' as const,
			where: { _tag: 'Local' as const },
			instance,
		})),
		...state.cores.flatMap((core) => {
			const rows = state.onCores.get(core.id)
			return rows?.live
				? rows.instances.map((instance) => ({
						_tag: 'Instance' as const,
						where: { _tag: 'Core' as const, coreId: core.id, name: core.name },
						instance,
					}))
				: []
		}),
	]
	const lastSeen = state.cores.flatMap((core) => {
		const rows = state.onCores.get(core.id)
		return rows && !rows.live
			? rows.instances.map((instance) => ({
					_tag: 'LastSeen' as const,
					where: { _tag: 'Core' as const, coreId: core.id, name: core.name },
					instance,
				}))
			: []
	})
	const followed = new Set(instances.flatMap(({ instance }) => instance.sharedInstance?.id ?? []))
	return [
		...instances,
		...lastSeen,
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
		 * takes only its own rows out, and watches again with a fresh copy. A Core's rows are its
		 * `CoreInstances` entry: `LastSeen` while the Core is off or before it first answers. The
		 * Cores and the shares are fetched once per subscriber, again on sign-in and on `refresh`.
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
			const backend = yield* Backend
			const session = yield* Session
			const queries = yield* Effect.context<CoreInstances | Query.Cache>()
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
				if ((yield* SubscriptionRef.get(session.signedIn)) === null)
					return { cores: [], shares: [] }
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
					/** Follows this machine's list: on a failure or an end it drops, then it retries. */
					const followLocal = Stream.runForEach(engine.WatchInstances(), (instances) =>
						Queue.offer(events, { _tag: 'Local', instances }),
					).pipe(
						Effect.catchCause((cause) =>
							Effect.logWarning('Lost the instances of this machine', cause),
						),
						Effect.andThen(Queue.offer(events, { _tag: 'Dropped' })),
						Effect.repeat(Schedule.spaced(RETRY_AFTER)),
					)

					/** Follows a Core's entry, opening it again a while after the Core drops. */
					const watchCore = (coreId: string) =>
						CoreInstances.changes({ coreId }).pipe(
							Stream.switchMap((result) =>
								AsyncResult.isFailure(result) && !result.waiting
									? Stream.concat(
											Stream.succeed(result),
											Stream.fromEffectDrain(
												Effect.andThen(
													Effect.sleep(RETRY_AFTER),
													CoreInstances.invalidate({ coreId }),
												),
											),
										)
									: Stream.succeed(result),
							),
							Stream.runForEach((result) => Queue.offer(events, { _tag: 'Core', coreId, result })),
							Effect.provideContext(queries),
						)

					yield* Effect.forkScoped(followLocal, {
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
								yield* FiberMap.run(watches, id, watchCore(id))
					})
					yield* Stream.merge(
						SubscriptionRef.changes(session.signedIn),
						Stream.fromPubSub(refreshes),
					).pipe(
						Stream.switchMap(() => Stream.fromEffect(fetchAccount(account))),
						Stream.runForEach(apply),
						Effect.forkScoped({ startImmediately: true }),
					)

					return Stream.fromQueue(events).pipe(
						Stream.mapAccum(
							(): State => ({
								cores: [],
								shares: [],
								local: [],
								onCores: new Map(),
							}),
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
	).pipe(Layer.provide(CoreInstances.layer))
}

/** How long a Core may take to list its instances before a push goes on without it. */
const CORE_ANSWER = '3 seconds'

/**
 * One of the account's Cores holding an instance of the share, as last seen, such as a server
 * made from it. A push names it so the backend keeps the share's home copy there.
 */
export const coreWithShare = Effect.fn('coreWithShare')(function* (sharedInstanceId: string) {
	const backend = yield* Backend
	const cores = yield* backend.ListCores().pipe(Effect.orElseSucceed(() => []))
	const holds = (coreId: string) =>
		CoreInstances.changes({ coreId }).pipe(
			Stream.map(AsyncResult.value),
			Stream.filter(Option.isSome),
			Stream.runHead,
			Effect.map(Option.flatten),
			Effect.timeoutOption(CORE_ANSWER),
			Effect.map((seen) =>
				Option.flatten(seen).pipe(
					Option.exists((instances) =>
						instances.some((each) => each.sharedInstance?.id === sharedInstanceId),
					),
				),
			),
		)
	const found = yield* Effect.forEach(
		cores,
		(core) => Effect.map(holds(core.id), (held) => (held ? core.id : null)),
		{ concurrency: 'unbounded' },
	)
	return found.find((coreId) => coreId !== null) ?? null
})
