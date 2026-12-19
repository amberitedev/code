import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { makeVIntl } from '../composables/i18n.ts'
import { notifyHomeAddressOnce } from './home-address-notice.ts'

const { formatMessage } = makeVIntl('en-US', {})

const makeMemoryStorage = () => {
	const store = new Map<string, string>()
	return {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, value)
		},
	}
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('notifyHomeAddressOnce', () => {
	test('notifies once and records the flag in localStorage', () => {
		const storage = makeMemoryStorage()
		vi.stubGlobal('localStorage', storage)

		const received: Array<{ type: 'info'; title: string }> = []
		const addNotification = (n: { type: 'info'; title: string }) => {
			received.push(n)
		}

		notifyHomeAddressOnce(addNotification, formatMessage)
		notifyHomeAddressOnce(addNotification, formatMessage)

		expect(received).toEqual([
			{
				type: 'info',
				title: 'People who join this server can see your home address.',
			},
		])
		expect(storage.getItem('home-address-notice')).toBe('true')
	})
})
