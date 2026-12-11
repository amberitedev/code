import { describe, expect, test } from 'vite-plus/test'

import {
	allowsUpdateChannel,
	newestEligibleUpdate,
	newestVersionForChannel,
} from './update-channels.ts'

const version = (id: string, version_type: string, date_published: string) => ({
	id,
	version_type,
	date_published,
})

describe('allowsUpdateChannel', () => {
	test('enforces policy and escalates when current version is less stable', () => {
		expect(allowsUpdateChannel({ version_type: 'release' }, 'release')).toBe(true)
		expect(allowsUpdateChannel({ version_type: 'beta' }, 'release')).toBe(false)
		expect(allowsUpdateChannel({ version_type: 'beta' }, 'release', 'beta')).toBe(true)
		expect(allowsUpdateChannel({ version_type: 'alpha' }, 'beta', 'alpha')).toBe(true)
		expect(allowsUpdateChannel({ version_type: 'unknown' }, 'release')).toBe(true)
	})
})

describe('newestEligibleUpdate', () => {
	const versions = [
		version('v1', 'release', '2026-01-01T00:00:00Z'),
		version('v2', 'release', '2026-02-01T00:00:00Z'),
		version('v3-beta', 'beta', '2026-03-01T00:00:00Z'),
		version('v4-alpha', 'alpha', '2026-04-01T00:00:00Z'),
	]

	test('picks newest strictly newer version on preferred channel', () => {
		expect(newestEligibleUpdate(versions, 'v1', '2026-01-01T00:00:00Z', 'release')?.id).toBe('v2')
		expect(newestEligibleUpdate(versions, 'v2', '2026-02-01T00:00:00Z', 'release')).toBeNull()
	})

	test('escalates to current version channel when less stable than policy', () => {
		expect(
			newestEligibleUpdate(versions, 'v1', '2026-01-01T00:00:00Z', 'release', 'beta')?.id,
		).toBe('v3-beta')
	})

	test('falls back to less stable channel only when preferred channel has no versions', () => {
		const betaOnly = [
			version('b1', 'beta', '2026-01-01T00:00:00Z'),
			version('b2', 'beta', '2026-02-01T00:00:00Z'),
		]
		expect(newestEligibleUpdate(betaOnly, 'b1', '2026-01-01T00:00:00Z', 'release')?.id).toBe('b2')
	})
})

describe('newestVersionForChannel', () => {
	const versions = [
		version('r1', 'release', '2026-01-01T00:00:00Z'),
		version('r2', 'release', '2026-02-01T00:00:00Z'),
		version('b1', 'beta', '2026-03-01T00:00:00Z'),
		version('a1', 'alpha', '2026-04-01T00:00:00Z'),
	]

	test('prefers most stable allowed channel and newest within it', () => {
		expect(newestVersionForChannel(versions, 'release')?.id).toBe('r2')
		expect(newestVersionForChannel(versions, 'beta')?.id).toBe('b1')
		expect(newestVersionForChannel(versions, 'alpha')?.id).toBe('a1')
		expect(newestVersionForChannel([], 'release')).toBeUndefined()
	})

	test('falls back when preferred channel has no versions', () => {
		const alphaOnly = [version('a1', 'alpha', '2026-01-01T00:00:00Z')]
		expect(newestVersionForChannel(alphaOnly, 'release')?.id).toBe('a1')
	})
})
