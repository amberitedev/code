import type { SharedInstanceSummary } from '@amberite/contracts/backend'
import type { AccountState } from '@amberite/contracts/desktop'
import { ProjectNotFound, VersionNotFound } from '@amberite/contracts/modrinth'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { Query } from 'effect/ui'
import { expect } from 'vite-plus/test'

import { Backend } from '../backend.ts'
import { Desktop } from '../desktop.ts'
import { Engine } from '../engine.ts'
import { Modrinth } from '../modrinth.ts'
import { knownAccount } from './account.testing.ts'
import { AccessibleShares, NotInstalledContent, ShareJoinPreview } from './sharing.ts'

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
