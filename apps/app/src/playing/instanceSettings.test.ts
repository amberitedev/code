import { describe, expect, it } from 'vitest'

import { customizes, draftUpdate, formatEnvVars, resetSection } from './instanceSettings.ts'
import { instance } from './testInstance.ts'

const fallback = { width: 854, height: 480 }

describe('instance settings', () => {
	it("follows the App's settings until a section sets a value, and a reset clears them all", () => {
		const survival = instance('Survival')
		expect(customizes(survival, 'java')).toBe(false)
		expect(customizes({ ...survival, memory: { maximum: 4096 } }, 'java')).toBe(true)
		expect(
			customizes({ ...survival, hooks: { ...survival.hooks, wrapper: 'gamemoderun' } }, 'hooks'),
		).toBe(true)
		expect(resetSection('hooks')).toEqual({
			hooks: { preLaunch: null, wrapper: null, postExit: null },
		})
	})

	it('reads typed fields as the old App did, and refuses what they cannot hold', () => {
		const survival = instance('Survival')
		expect(draftUpdate('name', '  ', survival, fallback)).toBeNull()
		expect(draftUpdate('javaArgs', ' -Xss2M  -XX:+UseG1GC ', survival, fallback)).toEqual({
			extraLaunchArgs: ['-Xss2M', '-XX:+UseG1GC'],
		})
		expect(draftUpdate('envVars', 'A=1 PATH=/bin FLAG', survival, fallback)).toEqual({
			customEnvVars: [
				{ name: 'A', value: '1' },
				{ name: 'PATH', value: '/bin' },
			],
		})
		expect(formatEnvVars([{ name: 'A', value: '1' }])).toBe('A=1')
		// A new width keeps the height the instance runs at.
		expect(draftUpdate('width', '1280', survival, fallback)).toEqual({
			gameResolution: { width: 1280, height: 480 },
		})
		expect(draftUpdate('height', '12.5', survival, fallback)).toBeNull()
		expect(draftUpdate('wrapper', '', survival, fallback)).toEqual({
			hooks: { ...survival.hooks, wrapper: null },
		})
	})
})
