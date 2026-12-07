import { AsyncResult } from 'effect/reactivity'
import { expect, it } from 'vite-plus/test'

import type { UninstalledSharedInstance } from './types.ts'
import { uninstalledSharedInstances } from './use-uninstalled-shared-instances.ts'

const share = (id: string, name = id): UninstalledSharedInstance => ({
	type: 'uninstalled_shared_instance',
	id: `uninstalled:${id}`,
	shared_instance_id: id,
	role: 'member',
	manager_id: 'owner',
	name,
	game_version: '1.21.1',
	loader: 'fabric',
})

const names = (result: ReturnType<typeof uninstalledSharedInstances>) =>
	result.sharedInstances.map((instance) => instance.name)

const cached = AsyncResult.success([share('a', 'cached a'), share('b', 'cached b'), share('c')])
const installed = new Set(['c'])

it('shows the cached shares that are not installed until the account list loads', () => {
	const result = uninstalledSharedInstances({
		userId: 'me',
		cached,
		ids: AsyncResult.initial(true),
		details: [],
		installed,
	})
	expect(names(result)).toEqual(['cached a', 'cached b'])
	expect(result.settled).toBe(false)
})

it('shows each loaded detail, a cached summary while one loads, and hides a share with none', () => {
	const result = uninstalledSharedInstances({
		userId: 'me',
		cached,
		ids: AsyncResult.success(['a', 'b', 'c', 'd']),
		details: [
			{ args: { sharedInstanceId: 'a' }, result: AsyncResult.success(share('a', 'loaded a')) },
			{ args: { sharedInstanceId: 'b' }, result: AsyncResult.initial(true) },
			{ args: { sharedInstanceId: 'd' }, result: AsyncResult.success(null) },
		],
		installed,
	})
	expect(names(result)).toEqual(['loaded a', 'cached b'])
	expect(result.uninstalledIds).toEqual(['a', 'b', 'd'])
	expect(result.settled).toBe(false)
})

it('shows nothing while signed out', () => {
	expect(
		uninstalledSharedInstances({
			userId: null,
			cached,
			ids: AsyncResult.success(['a']),
			details: [],
			installed,
		}).sharedInstances,
	).toEqual([])
})
