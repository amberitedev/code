import { describe, expect, test } from 'vite-plus/test'

import { addNotification } from './notifications.ts'

describe('addNotification', () => {
	const empty = { notifications: [], nextId: 0 }

	test('counts up a shown notification with the same title, text and type', () => {
		const first = addNotification(empty, [], { title: 'Offline', type: 'error' })
		const second = addNotification(first.state, [first.next.id], {
			title: 'Offline',
			type: 'error',
		})
		expect(second.next).toMatchObject({ id: first.next.id, count: 2 })
		expect(second.state.notifications).toHaveLength(1)
	})

	test('starts a new one once the repeated one has closed', () => {
		const first = addNotification(empty, [], { title: 'Offline', type: 'error' })
		const second = addNotification(first.state, [], { title: 'Offline', type: 'error' })
		expect(second.next).toMatchObject({ count: 1 })
		expect(second.next.id).not.toBe(first.next.id)
		expect(second.state.notifications).toEqual([second.next])
	})

	test('keeps a different type apart', () => {
		const first = addNotification(empty, [], { title: 'Saved', type: 'success' })
		const second = addNotification(first.state, [first.next.id], { title: 'Saved', type: 'info' })
		expect(second.next.count).toBe(1)
		expect(second.state.notifications).toHaveLength(2)
	})
})
