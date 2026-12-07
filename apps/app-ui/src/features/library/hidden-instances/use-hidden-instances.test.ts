import { Query } from 'effect/ui'
import { expect, it } from 'vite-plus/test'

import { ListHiddenInstances } from './queries.ts'
import { SetInstanceHidden } from './use-hidden-instances.ts'

it('hides an instance in the account list at once, and reads that list again after', () => {
	const hide = SetInstanceHidden.make({ userId: 'me', instanceId: 'b', hidden: true })
	expect(
		Query.applyPatches(hide.optimistic, ListHiddenInstances, { userId: 'me' }, ['a', 'b']),
	).toEqual(['b', 'a'])
	expect(
		Query.applyPatches(hide.optimistic, ListHiddenInstances, { userId: 'other' }, ['a']),
	).toEqual(['a'])
	expect(Query.invalidatesEntry(hide, ListHiddenInstances, { userId: 'me' })).toBe(true)
	expect(Query.invalidatesEntry(hide, ListHiddenInstances, { userId: 'other' })).toBe(false)

	const show = SetInstanceHidden.make({ userId: 'me', instanceId: 'b', hidden: false })
	expect(
		Query.applyPatches(show.optimistic, ListHiddenInstances, { userId: 'me' }, ['a', 'b']),
	).toEqual(['a'])
})
