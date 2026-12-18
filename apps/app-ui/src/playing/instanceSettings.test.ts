import { describe, expect, it } from 'vitest'

import { instanceUpdate, settingsDraft } from './instanceSettings.ts'
import { instance } from './testInstance.ts'

describe('instance settings', () => {
	it("follows the App's settings until a section is customized", () => {
		const update = instanceUpdate(settingsDraft(instance('Survival')), instance('Survival'))
		expect(update).toMatchObject({
			name: 'Survival',
			javaPath: null,
			memory: null,
			extraLaunchArgs: null,
			customEnvVars: null,
			forceFullscreen: null,
			gameResolution: null,
			hooks: { preLaunch: null, wrapper: null, postExit: null },
		})
	})

	it('reads arguments and variables one per line, and keeps the name when emptied', () => {
		const draft = {
			...settingsDraft(instance('Survival')),
			name: '  ',
			launchArgs: '-Xss2M\n\n -XX:+UseG1GC ',
			envVars: 'A=1\nPATH = /bin:/usr/bin\nFLAG',
			hooks: { preLaunch: ' echo hi ', wrapper: '', postExit: '' },
		}
		const update = instanceUpdate(draft, instance('Survival'))
		expect(update.name).toBeUndefined()
		expect(update.extraLaunchArgs).toEqual(['-Xss2M', '-XX:+UseG1GC'])
		expect(update.customEnvVars).toEqual([
			{ name: 'A', value: '1' },
			{ name: 'PATH', value: '/bin:/usr/bin' },
			{ name: 'FLAG', value: '' },
		])
		expect(update.hooks).toEqual({ preLaunch: 'echo hi', wrapper: null, postExit: null })
		expect(settingsDraft({ ...instance('S'), extraLaunchArgs: ['-a', '-b'] }).launchArgs).toBe(
			'-a\n-b',
		)
	})
})
