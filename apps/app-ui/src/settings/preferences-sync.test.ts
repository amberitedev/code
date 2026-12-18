import type { UserPreferences } from '@amberite/contracts/backend'
import { describe, expect, it } from 'vitest'

import { clientSettings as client } from './fixtures.ts'
import { preferencesUpdate, withPreferences } from './preferences-sync.ts'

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
			},
		})
	})

	it('always writes the language', () => {
		expect(preferencesUpdate(client, { ...client, locale: 'de-DE' })).toEqual({
			localization: { locale: 'de-DE' },
		})
	})
})

describe('withPreferences', () => {
	const preferences: UserPreferences = {
		appearance: { auto: false, theme: 'oled' },
		behavior: {
			minimizeApp: true,
			refocusOnGameClose: false,
			hideRightSidebar: false,
			showJumpIn: false,
			compactInstanceCards: false,
			showPlayTime: true,
			hideNametag: false,
			showAllScreenshots: true,
			showFilesTabInInstances: true,
			showWorldsTabInInstances: true,
			showScreenshotsTabInInstances: false,
			showSkinSelectorInSidebar: true,
			quickInstanceCount: 20,
			warnOnUnknownModpacks: true,
			skipNonEssentialWarnings: false,
		},
		localization: { locale: 'fr-FR' },
		layouts: {
			mods: 'grid',
			plugins: 'grid',
			datapacks: 'grid',
			shaders: 'grid',
			resourcepacks: 'grid',
			modpacks: 'grid',
			servers: 'grid',
			users: 'grid',
		},
		sidebars: { rightAlignedSearch: false, leftAlignedContent: false },
		social: { friendPrivacy: 'everyone', sharedInstancesPrivacy: 'friends' },
	}

	it('takes each synced group from the account', () => {
		const next = withPreferences({ ...client, syncBehaviorAcrossDevices: true }, preferences)
		expect(next.hideOnProcessStart).toBe(true)
		expect(next.showJumpIn).toBe(client.showJumpIn)
		expect(next.theme).toBe(client.theme)
		expect(next.locale).toBe('fr-FR')
	})

	it('reads an automatic theme as the system theme', () => {
		const auto = { ...preferences, appearance: { auto: true, theme: 'oled' } } as const
		expect(withPreferences({ ...client, syncThemeAcrossDevices: true }, auto).theme).toBe('system')
	})
})
