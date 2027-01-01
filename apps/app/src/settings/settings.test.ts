import type { SharedSettings } from '@amberite/contracts/settings'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { EnterFocusesFirst } from '@amberite/ui/layouts/wrapped/settings/language-settings/LanguageSettings'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { expect } from 'vitest'

import { englishIntl } from '../i18n.ts'
import { Theme } from '../shell/theme.ts'
import { DebugExports } from '../troubleshooting/debug-exports.ts'
import type { SettingsTab } from './message.ts'
import { ADVANCED_ROWS, searchEntries } from './search-entries.ts'
import { RetrySettings, SaveClientSettings, SettingsModalNoDeps } from './SettingsModal.ts'
import { clientSettings as client } from './fixtures.ts'
import { parseArgs, parseEnvVars } from './system-tabs.ts'

const shared: SharedSettings = {
	memory: { maximum: 2048 },
	jvmArgs: [],
	envVars: [],
	hooks: { preLaunch: null, wrapper: null, postExit: null },
}

const scene = (
	tab: SettingsTab,
	{
		showChecklist = true,
		sharedFails = false,
	}: { showChecklist?: boolean; sharedFails?: boolean } = {},
) =>
	Effect.map(HtmlScene.make(SettingsModalNoDeps, { open: true, tab }), (scene) => {
		const opened = scene
			.shared(I18n, englishIntl)
			.shared(Theme, { preferred: 'dark', preferredDark: 'dark', active: 'dark', system: 'cocoa' })
			.shared(DebugExports, { exports: [], choosing: [] })
			.loaded('onboarding', {
				showChecklist,
				createdInstance: false,
				signedIntoMinecraft: false,
			})
			.loaded('client', client)
		return (
			sharedFails ? opened.loadFailed('shared', 'disk full') : opened.loaded('shared', shared)
		)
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
	})

/** The box around a row's text field, which focuses the field on a click. */
const fieldOf = (id: string) =>
	Locator.make(`the ${id} field`, (root) =>
		Locator.all(
			root,
			Locator.inside(Locator.attr('data-setting', id), Locator.className('self-stretch')),
		),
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
			.expectMount(FocusInputOnClick({}))
			.expectMount(EnterFocusesFirst({}))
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
				detail: 'disk full',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'An error occurred', text: 'disk full', type: 'error' },
				}),
			),
	),
)

it.effect('the checklist switch shows only while there is a checklist', () =>
	Effect.gen(function* () {
		const checklist = HtmlLocator.role('switch', { name: 'Show Getting started checklist' })
		yield* Effect.map(scene('behavior'), (scene) => scene.expect(checklist).toExist())
		yield* Effect.map(scene('behavior', { showChecklist: false }), (scene) =>
			scene.expect(checklist).toBeAbsent(),
		)
	}),
)

it.effect('launch settings that could not be read offer Refresh', () =>
	Effect.map(scene('launch', { sharedFails: true }), (scene) =>
		scene
			.expectMount(fieldOf('width'), FocusInputOnClick({}))
			.expectMount(fieldOf('height'), FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Refresh' }))
			.expectExact(RetrySettings)
			.resolve(RetrySettings, Component.noop),
	),
)

it.effect('the Appearance page lists the languages', () =>
	Effect.map(scene('appearance'), (scene) =>
		scene
			.expectMount(FocusInputOnClick({}))
			.expectMount(EnterFocusesFirst({}))
			.expect(HtmlLocator.role('radio', { name: /^English/ }))
			.toExist(),
	),
)

// Rows other components draw, such as an account's, are theirs to keep.
it.effect.each(['appearance', 'behavior', 'launch'] as const)(
	'every setting the search finds on the %s page is there to show',
	(tab) =>
		Effect.map(scene(tab), (scene) => {
			const page = {
				appearance: [],
				behavior: [],
				launch: ['width', 'height', ...ADVANCED_ROWS],
			}[tab].reduce(
				(page, id) => page.expectMount(fieldOf(id), FocusInputOnClick({})),
				tab === 'appearance'
					? scene.expectMount(FocusInputOnClick({})).expectMount(EnterFocusesFirst({}))
					: scene,
			)
			searchEntries(englishIntl, [])
				.filter((entry) => entry.tab === tab && !/^java-\d+$/.test(entry.id))
				.reduce((page, { id }) => page.expect(Locator.attr('data-setting', id)).toExist(), page)
		}),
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
