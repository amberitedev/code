import type { SharedInstanceSummary } from '@amberite/contracts/backend'
import type { AccountState } from '@amberite/contracts/desktop'
import { ProjectNotFound, VersionNotFound } from '@amberite/contracts/modrinth'
import { it } from '@effect/vitest'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { RpcClientError } from 'effect/rpc'
import * as TestClock from 'effect/testing/TestClock'
import { Socket } from 'effect/socket'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Backend } from '../backend.ts'
import { Cores } from '../core.ts'
import { Desktop } from '../desktop.ts'
import { Engine } from '../engine.ts'
import { Modrinth } from '../modrinth.ts'
import { knownAccount } from './account.testing.ts'
import {
	AccessibleShares,
	NotInstalledContent,
	ShareHistory,
	ShareInviteLinks,
	ShareJoinPreview,
} from './sharing.ts'

const share = (id: string, ownerId: string): SharedInstanceSummary => ({
	id,
	name: id,
	icon: null,
	iconConfig: null,
	ownerId,
	version: 1,
	gameVersion: '1.21.1',
	loader: 'fabric',
})

it.effect('lists the shares of whoever is signed in, live, and which they own', () =>
	Effect.gen(function* () {
		const account = yield* SubscriptionRef.make<AccountState>({ _tag: 'SignedOut' })
		const desktop = Layer.succeed(Desktop)({
			WatchAccount: () => SubscriptionRef.changes(account),
		} as Partial<Desktop['Service']> as Desktop['Service'])
		const layer = Layer.merge(AccessibleShares.layer, Query.layer()).pipe(
			Layer.provideMerge(desktop),
		)
		yield* Effect.gen(function* () {
			const lists = yield* Queue.unbounded<ReadonlyArray<readonly [string, boolean]>>()
			yield* AccessibleShares.changes({}).pipe(
				Stream.filter(AsyncResult.isSuccess),
				Stream.map(({ value }) => value.map(({ id, owned }) => [id, owned] as const)),
				Stream.runForEach((shares) => Queue.offer(lists, shares)),
				Effect.forkScoped,
			)
			expect(yield* Queue.take(lists)).toEqual([])
			const theirs = share('theirs', 'friend')
			yield* SubscriptionRef.set(account, knownAccount('me', [share('mine', 'me'), theirs]))
			expect(yield* Queue.take(lists)).toEqual([
				['mine', true],
				['theirs', false],
			])
			yield* SubscriptionRef.set(account, knownAccount('me', [theirs]))
			expect(yield* Queue.take(lists)).toEqual([['theirs', false]])
			yield* SubscriptionRef.set(account, { _tag: 'SignedOut' })
			expect(yield* Queue.take(lists)).toEqual([])
		}).pipe(Effect.provide(layer))
	}),
)

it.effect(
	'the history of a server on a Core that is off fails, and does not crash its page',
	() => {
		const off = new RpcClientError.RpcClientError({
			reason: new Socket.SocketOpenError({ kind: 'Unknown', cause: 'refused' }),
		})
		const cores = Layer.mock(Cores)({
			client: () => Effect.succeed({ WatchSharedInstanceHistory: () => Stream.fail(off) } as never),
		})
		return Effect.gen(function* () {
			const failure = yield* ShareHistory.changes({
				where: { _tag: 'Core', coreId: 'home', name: 'Home' },
				instanceId: 'survival',
			}).pipe(
				Stream.filter(AsyncResult.isFailure),
				Stream.runHead,
				Effect.flatMap(Effect.fromOption),
			)
			expect(Cause.findErrorOption(failure.cause)).toEqual(Option.some(off))
		}).pipe(
			Effect.provide(
				Layer.merge(ShareHistory.layer, Query.layer()).pipe(
					Layer.provideMerge(Layer.merge(cores, Layer.mock(Engine)({}))),
				),
			),
		)
	},
)

it.effect("this machine's share feeds start again when their connection is lost", () => {
	let asked = 0
	const lost = new RpcClientError.RpcClientError({
		reason: new Socket.SocketReadError({ cause: 'closed' }),
	})
	const engine = Layer.succeed(Engine, {
		WatchSharedInstanceInvites: () =>
			Stream.suspend(() => {
				asked += 1
				return asked === 1 ? Stream.fail(lost) : Stream.concat(Stream.make([]), Stream.never)
			}),
	} as unknown as Engine['Service'])
	return Effect.gen(function* () {
		const links = yield* Effect.forkScoped(
			ShareInviteLinks.changes({ instanceId: 'survival' }).pipe(
				Stream.filter(AsyncResult.isSuccess),
				Stream.runHead,
			),
		)
		yield* TestClock.adjust('2 seconds')
		expect(Option.isSome(yield* Fiber.join(links))).toBe(true)
		expect(asked).toBe(2)
	}).pipe(
		Effect.provide(
			Layer.merge(ShareInviteLinks.layer, Query.layer()).pipe(Layer.provideMerge(engine)),
		),
	)
})

it.effect("lists a share's files, without the versions Modrinth no longer has", () => {
	const modrinth = Layer.succeed(Modrinth, {
		getVersion: (id: string) =>
			id === 'gone'
				? Effect.fail(new VersionNotFound())
				: Effect.succeed({
						id,
						projectId: `project-${id}`,
						name: `Release ${id}`,
						versionNumber: '1.0',
						files: [{ filename: `${id}.zip` }],
					}),
		getProject: (id: string) =>
			id === 'project-shader'
				? Effect.succeed({ id, title: 'Complementary', projectType: 'shader', iconUrl: null })
				: Effect.fail(new ProjectNotFound()),
	} as unknown as Modrinth['Service'])
	const layer = Layer.merge(NotInstalledContent.layer, Query.layer()).pipe(
		Layer.provideMerge(modrinth),
	)
	return Effect.gen(function* () {
		const contents = yield* NotInstalledContent.changes({
			versionIds: ['shader', 'gone', 'private'],
			externalFiles: [{ fileName: 'homemade.jar', fileType: 'mod' }],
		}).pipe(Stream.filter(AsyncResult.isSuccess), Stream.runHead, Effect.flatMap(Effect.fromOption))
		expect(
			contents.value.map(({ file_name, project_type, project }) => [
				file_name,
				project_type,
				project?.title,
			]),
		).toEqual([
			['homemade.jar', 'mod', undefined],
			['shader.zip', 'shaderpack', 'Complementary'],
			['private.zip', 'mod', 'Release private'],
		])
	}).pipe(Effect.provide(layer))
})

it.effect('an invite opened again sees that its share was installed since', () => {
	const instances: Array<unknown> = []
	const engine = Layer.succeed(Engine, {
		GetSharedInstanceInstallPreview: () =>
			Effect.succeed({
				sharedInstanceId: 'share',
				name: 'Skyblock',
				gameVersion: '1.21.1',
				loader: 'fabric',
				iconUrl: null,
				modCount: 0,
				contentVersionIds: [],
				externalFiles: [],
			}),
		WatchInstances: () => Stream.sync(() => [...instances]),
	} as unknown as Engine['Service'])
	const layer = Layer.merge(ShareJoinPreview.layer, Query.layer()).pipe(
		Layer.provideMerge(engine),
		Layer.provideMerge(Layer.succeed(Backend, {} as Backend['Service'])),
	)
	const opened = ShareJoinPreview.changes({
		source: { _tag: 'Joined', share: { ...share('share', 'me'), owned: true } },
	}).pipe(
		Stream.filter(AsyncResult.isSuccess),
		Stream.runHead,
		Effect.flatMap(Effect.fromOption),
		Effect.map(({ value }) => value.installed),
	)
	return Effect.gen(function* () {
		expect(yield* opened).toBeNull()
		instances.push({ id: 'local:1', name: 'Skyblock', sharedInstance: { id: 'share' } })
		expect(yield* opened).toEqual({ id: 'local:1', name: 'Skyblock' })
	}).pipe(Effect.provide(layer))
})

it.effect('opening a share fails with the reason when the instances are refused', () => {
	const engine = Layer.succeed(Engine, {
		GetSharedInstanceInstallPreview: () =>
			Effect.succeed({ modCount: 0, contentVersionIds: [], externalFiles: [] }),
		WatchInstances: () => Stream.die('The database is locked.'),
	} as unknown as Engine['Service'])
	return Effect.gen(function* () {
		const failed = yield* Effect.flip(
			ShareJoinPreview.get({
				source: { _tag: 'Joined', share: { ...share('share', 'me'), owned: true } },
			}),
		)
		expect(failed.message).toBe('The database is locked.')
	}).pipe(
		Effect.provide(
			Layer.merge(ShareJoinPreview.layer, Query.layer()).pipe(
				Layer.provideMerge(engine),
				Layer.provideMerge(Layer.succeed(Backend, {} as Backend['Service'])),
			),
		),
	)
})
