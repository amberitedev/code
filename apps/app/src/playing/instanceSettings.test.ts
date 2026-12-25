import type { SharedSettings } from '@amberite/contracts/settings'
import { describe, expect, it } from 'vitest'

import { clientSettings } from '../settings/fixtures.ts'
import {
	appValues,
	customizes,
	customValues,
	draftUpdate,
	draftUpdates,
	formatEnvVars,
	resetSection,
} from './instanceSettings.ts'
import { instance } from './testInstance.ts'

const shared: SharedSettings = {
	memory: { maximum: 3072 },
	jvmArgs: ['-Xss2M'],
	envVars: [['A', '1']],
	hooks: { preLaunch: null, wrapper: 'gamemoderun', postExit: null },
}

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

	it('customizing takes every App value of the section at once, the Java it runs on included', () => {
		const app = { client: clientSettings, shared, javaPath: '/java/21' }
		expect(appValues('java', app)).toEqual({
			memory: { maximum: 3072 },
			javaPath: '/java/21',
			extraLaunchArgs: ['-Xss2M'],
			customEnvVars: [{ name: 'A', value: '1' }],
		})
		expect(appValues('window', app)).toEqual({
			forceFullscreen: clientSettings.forceFullscreen,
			gameResolution: clientSettings.gameResolution,
		})
	})

	it('remembers every value of a section, so Customize after a reset brings them back', () => {
		const custom = instance('Survival', {
			memory: { maximum: 4096 },
			extraLaunchArgs: ['-Xmx4G'],
			gameResolution: { width: 1280, height: 720 },
		})
		expect(customValues(custom, 'java')).toEqual({
			memory: { maximum: 4096 },
			javaPath: null,
			extraLaunchArgs: ['-Xmx4G'],
			customEnvVars: null,
		})
		expect(customValues(custom, 'window')).toEqual({
			forceFullscreen: null,
			gameResolution: { width: 1280, height: 720 },
		})
	})

	it('saves width and height typed together, and skips text a field cannot hold', () => {
		const survival = instance('Survival')
		expect(draftUpdates({ width: '1920', height: '1080' }, survival, fallback)).toEqual({
			gameResolution: { width: 1920, height: 1080 },
		})
		expect(
			draftUpdates(
				{ name: ' ', wrapper: 'gamemoderun', postExit: 'echo done' },
				survival,
				fallback,
			),
		).toEqual({ hooks: { preLaunch: null, wrapper: 'gamemoderun', postExit: 'echo done' } })
	})
})
