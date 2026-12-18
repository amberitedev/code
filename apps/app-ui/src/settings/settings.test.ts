import type { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { expect } from 'vitest'

import { englishIntl } from '../i18n.ts'
import { Theme } from '../shell/theme.ts'
import type { SettingsTab } from './message.ts'
import { RestartApp } from '../shell/app-update.ts'
import { CancelMove, SaveClientSettings, SettingsModalNoDeps } from './SettingsModal.ts'
import { parseArgs, parseEnvVars } from './system-tabs.ts'

const client: ClientSettings = {
	maxConcurrentDownloads: 10,
	maxConcurrentWrites: 10,
	theme: 'dark',
	locale: 'en-US',
	defaultPage: 'home',
	collapsedNavigation: false,
	hideNametagSkinsPage: false,
	advancedRendering: true,
	nativeDecorations: false,
	toggleSidebar: false,
	syncThemeAcrossDevices: false,
	syncBehaviorAcrossDevices: false,
	syncFeaturesAcrossDevices: false,
	showFilesTabInInstances: true,
	showWorldsTabInInstances: true,
	showScreenshotsTabInInstances: true,
	showSkinSelectorInSidebar: true,
	showJumpIn: true,
	alwaysShowCopyDetails: false,
	hideInstalledModpacks: false,
	advancedFiltersCollapsed: false,
	dismissedPhotosensitivityFilterWarning: false,
	friendsActiveCollapsed: false,
	friendsOnlineCollapsed: false,
	friendsOfflineCollapsed: false,
	friendsPendingCollapsed: false,
	telemetry: true,
	discordRpc: true,
	personalizedAds: false,
	forceFullscreen: false,
	gameResolution: { width: 854, height: 480 },
	hideOnProcessStart: false,
	refocusOnGameClose: false,
	compactInstanceCards: false,
	showPlayTime: true,
	warnOnUnknownModpacks: true,
	skipNonEssentialWarnings: false,
	sandbox: {
		mode: 'never',
		allowNetwork: true,
		allowDownloads: true,
		allowDocuments: false,
		extraPaths: [],
	},
	customDir: null,
	developerMode: false,
	featureFlags: {},
	skippedUpdate: null,
	pendingUpdateToastForVersion: null,
	autoDownloadUpdates: null,
}

const shared: SharedSettings = {
	memory: { maximum: 2048 },
	jvmArgs: [],
	envVars: [],
	hooks: { preLaunch: null, wrapper: null, postExit: null },
}

const scene = (tab: SettingsTab, movingTo: string | null = null) =>
	Effect.map(HtmlScene.make(SettingsModalNoDeps, { open: true, tab }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(Theme, { preferred: 'dark', active: 'dark' })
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
			.loaded('directory', { current: 'C:/Amberite', movingTo })
			.loaded('checklistDismissed', false),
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

/** The area around a number input that focuses it on a click. */
const inputArea = (name: string) =>
	Locator.make(`the area around ${name}`, (root) =>
		Locator.all(root, Locator.className('self-stretch')).filter(
			(area) => Locator.all(area, HtmlLocator.role('spinbutton', { name })).length > 0,
		),
	)

it.effect('a pending move of the app directory can be canceled or made now', () =>
	Effect.map(scene('resources', 'D:/Games'), (scene) =>
		scene
			.mounted(inputArea('Maximum concurrent downloads'), FocusInputOnClick)
			.mounted(inputArea('Maximum concurrent writes'), FocusInputOnClick)
			.expect(Locator.text('C:/Amberite'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Cancel move' }))
			.expectExact(CancelMove)
			.resolve(CancelMove, { _tag: 'Done' })
			.click(HtmlLocator.role('button', { name: 'Move and restart now' }))
			.expectExact(RestartApp)
			.resolve(RestartApp, Component.noop),
	),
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
