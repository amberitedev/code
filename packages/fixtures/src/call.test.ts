import { describe, expect, it } from 'vite-plus/test'

import { restartIfPatched } from './call.ts'
import { begin, state } from './context.ts'

describe('restarting a patched program', () => {
	it('is asked for once by calls made together, and fails only with its own restart', async () => {
		/** The restarts asked for, each finished by the test with the state it leaves. */
		const asked: Array<(state: string) => void> = []
		begin({
			worktree: '',
			primary: '',
			data: '',
			runtime: () => ({
				programs: {},
				hideWindows: true,
				apps: [],
				cores: [],
				urls: { backend: '' },
			}),
			halt: async () => {},
			startStack: async () => {},
			restart: () => new Promise((resolve) => asked.push(resolve)),
			stop: async () => 'stopped',
		})
		state.dirty.add('backend')
		const together = Promise.allSettled([restartIfPatched('backend'), restartIfPatched('backend')])
		expect(asked).toHaveLength(1)
		asked[0]!('failed')
		// Both waited for the one restart, so both learn it failed.
		expect((await together).map((call) => call.status)).toEqual(['rejected', 'rejected'])

		// The failed restart left the program marked, so the next call asks again.
		const again = restartIfPatched('backend')
		expect(asked).toHaveLength(2)
		asked[1]!('running')
		await again
		expect(state.dirty.has('backend')).toBe(false)
		// Nothing is patched now, so nothing more is asked.
		await restartIfPatched('backend')
		expect(asked).toHaveLength(2)
	})
})
