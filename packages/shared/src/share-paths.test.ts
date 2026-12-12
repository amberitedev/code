import { describe, expect, it } from 'vite-plus/test'

import cases from '../cases/server-share-carries.json' with { type: 'json' }
import { serverShareCarries } from './share-paths.ts'

describe('serverShareCarries', () => {
	it.each(cases)('$path: $carries', ({ path, carries }) => {
		expect(serverShareCarries(path)).toBe(carries)
	})
})
