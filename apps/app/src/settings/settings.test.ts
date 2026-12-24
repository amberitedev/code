import type { SharedSettings } from '@amberite/contracts/settings'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { expect } from 'vitest'

import { englishIntl } from '../i18n.ts'
import { Theme } from '../shell/theme.ts'
import { DebugExports } from '../troubleshooting/debug-exports.ts'
import type { SettingsTab } from './message.ts'
import { SaveClientSettings, SettingsModalNoDeps } from './SettingsModal.ts'
import { clientSettings as client } from './fixtures.ts'
import { parseArgs, parseEnvVars } from './system-tabs.ts'

const shared: SharedSettings = {
	memory: { maximum: 2048 },
	jvmArgs: [],
	envVars: [],
	hooks: { preLaunch: null, wrapper: null, postExit: null },
}

const scene = (tab: SettingsTab) =>
	Effect.map(HtmlScene.make(SettingsModalNoDeps, { open: true, tab }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(Theme, { preferred: 'dark', active: 'dark', system: 'cocoa' })
			.shared(DebugExports, { exports: [], choosing: [] })
			.loaded('client', client)
			.loaded('shared', shared)
			.loaded('accounts', { signedIn: null, saved: [] })
			.loaded('update', { _tag: 'UpToDate' })
			.loaded('info', {
				version: '1.0.0',
				platform: 'windows',
				osVersion: '11',
				dev: true,
				updatesEnabled: false,
			})
			.loaded('checklistDismissed', false)
			.loaded('memory', 16 * 1024 * 1024),
	)

it.effect('a switch saves the setting it names', () =>
	Effect.map(scene('behavior'), (scene) =>
		scene
			.click(HtmlLocator.role('switch', { name: 'Compact mode' }))
			.expectExact(SaveClientSettings.make({ settings: { ...client, compactInstanceCards: true } }))
			.resolve(SaveClientSettings, { _tag: 'Done' }),
	),
)

it.effect('six clicks on the logo turn developer mode on', () =>
	Effect.map(scene('appearance'), (scene) => {
		const logo = HtmlLocator.role('button', { name: 'Toggle developer mode' })
		return scene
			.click(logo)
			.click(logo)
			.click(logo)
			.click(logo)
			.click(logo)
			.click(logo)
			.expectExact(SaveClientSettings.make({ settings: { ...client, developerMode: true } }))
			.resolve(SaveClientSettings, { _tag: 'Done' })
	}),
)

it.effect('a setting that fails to save says so', () =>
	Effect.map(scene('behavior'), (scene) =>
		scene
			.click(HtmlLocator.role('switch', { name: 'Compact mode' }))
			.expectExact(SaveClientSettings)
			.resolve(SaveClientSettings, {
				_tag: 'Failed',
				title: 'Could not save settings',
				detail: 'disk full',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not save settings', text: 'disk full', type: 'error' },
				}),
			),
	),
)

it('Java arguments split on any run of whitespace', () => {
	expect(parseArgs(' -Xss2M  -Dfoo=bar ')).toEqual(['-Xss2M', '-Dfoo=bar'])
})

it('environment variables read as KEY=value pairs', () => {
	expect(parseEnvVars(' A=1 B=x=y bad =skip ')).toEqual([
		['A', '1'],
		['B', 'x=y'],
	])
})
