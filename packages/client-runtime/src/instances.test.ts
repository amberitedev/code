import type { ListedCore, SharedInstanceSummary } from '@amberite/contracts/backend'
import type { Instance } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { TestClock } from 'effect/testing'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import { Backend } from './backend.ts'
import { type CoreClient, Cores } from './core.ts'
import { Engine } from './engine.ts'
import { CoreInstances, coreWithShare, InstanceList, type InstanceListRow } from './instances.ts'
import * as QueryCache from './queryCache.ts'
import { Session } from './session.ts'

type Instances = ReadonlyArray<Instance>

/** An instance named `id`, following the share `share` when given. */
const instance = (id: string, share?: string): Instance => ({
	id,
	kind: { _tag: 'Client' },
	path: id,
	installStage: 'installed',
	name: id,
	iconPath: null,
	iconConfig: null,
	gameVersion: '1.21.1',
	protocolVersion: null,
	loader: 'fabric',
	loaderVersion: null,
	link: null,
	sharedInstance: share
		? {
				id: share,
				role: 'member',
				managerId: null,
				serverManagerName: null,
				serverManagerIconUrl: null,
				linkedUserId: null,
				status: 'upToDate',
				appliedVersion: 1,
				latestVersion: 1,
				restoredFromRemote: false,
			}
		: null,
	quarantined: false,
	launchBlocked: false,
	contentLocked: false,
	updateChannel: 'release',
	created: DateTime.makeUnsafe(0),
	modified: DateTime.makeUnsafe(0),
	lastPlayed: null,
	submittedTimePlayed: 0,
	recentTimePlayed: 0,
	javaPath: null,
	extraLaunchArgs: null,
	customEnvVars: null,
	memory: null,
	forceFullscreen: null,
	gameResolution: null,
	hooks: { preLaunch: null, wrapper: null, postExit: null },
	sandbox: {
		mode: null,
		allowNetwork: null,
		allowDownloads: null,
		allowDocuments: null,
		extraPaths: null,
	},
	visibleTabs: { files: true, worlds: true, screenshots: true },
})

const core = (id: string): ListedCore => ({
	id,
	name: `${id} name`,
	version: null,
	address: 'https://192.168.1.2:16662',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-01-01',
	lastSeen: '2026-01-01',
})

const share = (id: string): SharedInstanceSummary => ({
	id,
	name: id,
	icon: null,
	iconConfig: null,
	ownerId: 'owner',
	version: 1,
	gameVersion: '1.21.1',
	loader: 'fabric',
})

/** One source's `WatchInstances`: each watch opens a feed the test sends lists to, or drops. */
const feed = Effect.gen(function* () {
	const open = yield* SubscriptionRef.make<Queue.Queue<Instances | 'drop'> | null>(null)
	const opened = SubscriptionRef.changes(open).pipe(
		Stream.filter((queue) => queue !== null),
		Stream.runHead,
		Effect.map(Option.getOrThrow),
	)
	return {
		watch: () =>
			Stream.unwrap(
				Effect.gen(function* () {
					const queue = yield* Queue.unbounded<Instances | 'drop'>()
					yield* SubscriptionRef.set(open, queue)
					return Stream.fromQueue(queue).pipe(
						Stream.takeWhile((instances) => instances !== 'drop'),
						Stream.concat(Stream.die('the connection dropped')),
					)
				}),
			),
		/** Sends a whole list once the source is watched. */
		send: (instances: Instances) =>
			Effect.flatMap(opened, (queue) => Queue.offer(queue, instances)),
		/** Drops the watch, as a Core going offline does. */
		drop: Effect.gen(function* () {
			yield* Queue.offer(yield* opened, 'drop')
			yield* SubscriptionRef.set(open, null)
		}),
	}
})

/**
 * A list over fresh fakes and `user`'s fresh cache, which `signIn` signs in as. The
 * `KeyValueStore` the cache saves to comes from the test.
 */
const setup = Effect.fn(function* (user = 'u1') {
	const queries = QueryCache.layer(user).pipe(
		Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore)(yield* KeyValueStore.KeyValueStore)),
	)
	const local = yield* feed
	const feeds = new Map([
		['a', yield* feed],
		['b', yield* feed],
	])
	const backend = { cores: [core('a')], shares: [share('s1'), share('s2')], shareFetches: 0 }

	// Each fake client has only the calls the list makes. An RPC client's calls are generic over
	// their options, so no partial object type-checks as one without going through `unknown`.
	const engine = Layer.succeed(Engine)({
		WatchInstances: local.watch,
	} as unknown as Engine['Service'])
	const cores = Layer.succeed(Cores)({
		client: (coreId) =>
			Effect.succeed({
				WatchInstances: feeds.get(coreId)!.watch,
			} as unknown as CoreClient),
	})
	const backendClient = Layer.succeed(Backend)({
		ListCores: () => Effect.succeed(backend.cores),
		ListSharedInstances: () =>
			Effect.sync(() => {
				backend.shareFetches++
				return backend.shares
			}),
	} as unknown as Backend['Service'])
	const context = yield* Layer.build(
		InstanceList.layer.pipe(
			Layer.provideMerge(Layer.mergeAll(engine, cores, backendClient, Session.layer, queries)),
		),
	)
	const list = Context.get(context, InstanceList)

	const latest = yield* SubscriptionRef.make<ReadonlyArray<InstanceListRow>>([])
	yield* Stream.runForEach(list.rows, (rows) => SubscriptionRef.set(latest, rows)).pipe(
		Effect.forkScoped({ startImmediately: true }),
	)
	/** Waits until the list is `expected`, as where and id per row. */
	const shows = (...expected: Array<string>) =>
		SubscriptionRef.changes(latest).pipe(
			Stream.map((rows) =>
				rows.map((row) =>
					row._tag === 'Install'
						? `install ${row.share.id}`
						: row._tag === 'LastSeen'
							? `seen ${row.where.coreId} ${row.instance.id}`
							: `${row.where._tag === 'Local' ? 'local' : row.where.coreId} ${row.instance.id}`,
				),
			),
			Stream.filter((shown) => JSON.stringify(shown) === JSON.stringify(expected)),
			Stream.runHead,
		)
	const signIn = Effect.provide(Session.set({ session: 'token', userId: user }), context)
	const refresh = list.refresh
	return { local, feeds, backend, shows, signIn, refresh }
})

it.effect('lists this machine, each Core, and the shares nothing follows yet', () =>
	Effect.gen(function* () {
		const { local, feeds, backend, shows, signIn } = yield* setup()
		yield* local.send([instance('mine', 's1')])
		yield* shows('local mine')
		expect(backend.shareFetches).toBe(0)

		yield* signIn
		yield* feeds.get('a')!.send([instance('smp')])
		yield* shows('local mine', 'a smp', 'install s2')
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)

it.effect('a Core that drops shows its last rows as seen, then comes back fresh', () =>
	Effect.gen(function* () {
		const { local, feeds, shows, signIn } = yield* setup()
		yield* signIn
		yield* local.send([instance('mine')])
		const a = feeds.get('a')!
		yield* a.send([instance('smp'), instance('old')])
		yield* shows('local mine', 'a smp', 'a old', 'install s1', 'install s2')

		yield* a.drop
		yield* shows('local mine', 'seen a smp', 'seen a old', 'install s1', 'install s2')

		yield* TestClock.adjust('5 seconds')
		yield* a.send([instance('smp')])
		yield* shows('local mine', 'a smp', 'install s1', 'install s2')
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)

it.effect('a refresh fetches the account again, and an unlisted Core leaves', () =>
	Effect.gen(function* () {
		const { local, feeds, backend, shows, signIn, refresh } = yield* setup()
		yield* signIn
		yield* local.send([])
		yield* feeds.get('a')!.send([instance('smp')])
		yield* shows('a smp', 'install s1', 'install s2')
		expect(backend.shareFetches).toBe(1)

		backend.cores = [core('b')]
		backend.shares = [share('s1')]
		yield* refresh
		yield* feeds.get('b')!.send([instance('creative')])
		yield* shows('b creative', 'install s1')
		expect(backend.shareFetches).toBe(2)
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)

it.effect('the next start shows a Core as last seen until its live copy replaces it', () =>
	Effect.gen(function* () {
		/** `user`'s session that sees Core a's `rows`, then ends, as the App closing does. */
		const session = (rows: ReadonlyArray<string>, expected: ReadonlyArray<string>, user?: string) =>
			Effect.scoped(
				Effect.gen(function* () {
					const { local, feeds, shows, signIn } = yield* setup(user)
					yield* signIn
					yield* local.send([])
					yield* shows(...expected, 'install s1', 'install s2')
					yield* feeds.get('a')!.send(rows.map((id) => instance(id)))
					yield* shows(...rows.map((id) => `a ${id}`), 'install s1', 'install s2')
				}),
			)
		yield* session(['smp'], [])
		yield* session(['creative'], ['seen a smp'])
		// Another account on this device starts with nothing saved, and saves apart.
		yield* session(['smp'], [], 'u2')
		yield* session([], ['seen a creative'])
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)

it.effect('a push names the Core holding the share, and does not wait on a silent one', () =>
	Effect.gen(function* () {
		const lists = new Map<string, Stream.Stream<Instances>>([
			['silent', Stream.never],
			['other', Stream.make([instance('smp', 's1')])],
			['home', Stream.make([instance('server', 's2')])],
		])
		const found = yield* coreWithShare('s2').pipe(
			Effect.provide(
				CoreInstances.layer.pipe(
					Layer.provideMerge(
						Layer.mergeAll(
							Layer.succeed(Cores)({
								client: (coreId) =>
									Effect.succeed({
										WatchInstances: () => lists.get(coreId)!,
									} as unknown as CoreClient),
							}),
							Layer.succeed(Backend)({
								ListCores: () => Effect.succeed([...lists.keys()].map(core)),
							} as unknown as Backend['Service']),
							QueryCache.layer('u1'),
						),
					),
				),
			),
			Effect.forkChild({ startImmediately: true }),
		)
		yield* TestClock.adjust('3 seconds')
		expect(yield* Fiber.join(found)).toBe('home')
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)
