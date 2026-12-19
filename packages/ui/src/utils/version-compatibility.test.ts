import { describe, expect, test } from 'vite-plus/test'

import { versionMatchesCompatibilityTarget } from './version-compatibility.ts'

const version = (loaders: Array<string>) => ({ game_versions: ['1.21.1'], loaders })

describe('versionMatchesCompatibilityTarget', () => {
	test('needs the target game version', () => {
		const target = { gameVersion: '1.20.1', loader: 'fabric' }
		expect(versionMatchesCompatibilityTarget(version(['fabric']), target)).toBe(false)
	})

	test('matches loaders across aliases and spellings', () => {
		const target = { gameVersion: '1.21.1', loader: 'Neo_Forge' }
		expect(versionMatchesCompatibilityTarget(version(['neo']), target)).toBe(true)
		expect(versionMatchesCompatibilityTarget(version(['forge']), target)).toBe(false)
		expect(
			versionMatchesCompatibilityTarget(version(['bukkit']), { ...target, loader: 'paper' }),
		).toBe(true)
	})

	test('skips the loader for content that has none', () => {
		const target = { gameVersion: '1.21.1', loader: '' }
		expect(
			versionMatchesCompatibilityTarget(version(['iris']), { ...target, projectType: 'shader' }),
		).toBe(true)
		expect(
			versionMatchesCompatibilityTarget(version(['mrpack']), {
				...target,
				projectType: 'modpack',
			}),
		).toBe(true)
		expect(
			versionMatchesCompatibilityTarget(version(['fabric']), {
				...target,
				projectType: 'datapack',
			}),
		).toBe(false)
		expect(versionMatchesCompatibilityTarget(version(['fabric']), target)).toBe(false)
	})
})
