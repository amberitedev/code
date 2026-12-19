import { describe, expect, it } from 'vitest'

import { clientSettings as client } from './fixtures.ts'
import { fromAccount, preferencesUpdate } from './preferences-sync.ts'

const synced = {
	...client,
	syncThemeAcrossDevices: true,
	syncBehaviorAcrossDevices: true,
	syncFeaturesAcrossDevices: true,
}

describe('preferencesUpdate', () => {
	it('writes only the setting that changed', () => {
		expect(preferencesUpdate(synced, { ...synced, toggleSidebar: true })).toEqual({
			behavior: { hideRightSidebar: true },
		})
		expect(preferencesUpdate(synced, { ...synced, theme: 'system' })).toEqual({
			appearance: { auto: true },
		})
	})

	it('writes nothing for a group this device keeps to itself', () => {
		expect(preferencesUpdate(client, { ...client, showJumpIn: false, theme: 'light' })).toBeNull()
		expect(preferencesUpdate(synced, { ...synced, telemetry: false })).toBeNull()
	})

	it('writes the whole group when its sync turns on', () => {
		expect(preferencesUpdate(client, { ...client, syncFeaturesAcrossDevices: true })).toEqual({
			behavior: {
				showJumpIn: client.showJumpIn,
				showFilesTabInInstances: client.showFilesTabInInstances,
				showWorldsTabInInstances: client.showWorldsTabInInstances,
				showScreenshotsTabInInstances: client.showScreenshotsTabInInstances,
				showSkinSelectorInSidebar: client.showSkinSelectorInSidebar,
				quickInstanceCount: client.quickInstanceCount,
			},
		})
	})

	it('always writes the language', () => {
		expect(preferencesUpdate(client, { ...client, locale: 'de-DE' })).toEqual({
			localization: { locale: 'de-DE' },
		})
	})
})

describe('fromAccount', () => {
	it('takes what the account chose for each synced group', () => {
		const { settings } = fromAccount(
			{ ...client, syncBehaviorAcrossDevices: true },
			{
				appearance: { auto: false, theme: 'oled' },
				behavior: { minimizeApp: true, showJumpIn: false },
				localization: { locale: 'fr-FR' },
			},
		)
		expect(settings.hideOnProcessStart).toBe(true)
		expect(settings.showJumpIn).toBe(client.showJumpIn)
		expect(settings.theme).toBe(client.theme)
		expect(settings.locale).toBe('fr-FR')
	})

	it("keeps and saves this device's value for what the account never chose", () => {
		const local = { ...client, locale: 'de-DE', syncThemeAcrossDevices: true }
		const { settings, unchosen } = fromAccount(local, { appearance: { auto: false } })
		expect(settings).toEqual(local)
		expect(unchosen).toEqual({
			appearance: { auto: false, theme: client.theme },
			localization: { locale: 'de-DE' },
		})
		expect(
			fromAccount(local, { localization: { locale: 'de-DE' }, appearance: { auto: true } }),
		).toEqual({ settings: { ...local, theme: 'system' }, unchosen: null })
	})
})
