import { describe, expect, it } from 'vitest'

import { clientSettings as client } from './fixtures.ts'
import { fromAccount, preferencesUpdate } from './preferences-sync.ts'

const synced = { ...client, syncSettings: true }

describe('preferencesUpdate', () => {
	it('writes only the setting that changed', () => {
		expect(preferencesUpdate(synced, { ...synced, toggleSidebar: true })).toEqual({
			behavior: { hideRightSidebar: true },
		})
		expect(preferencesUpdate(synced, { ...synced, theme: 'system' })).toEqual({
			appearance: { auto: true },
		})
	})

	it('writes nothing while syncing is off, or for a setting that stays on this device', () => {
		expect(preferencesUpdate(client, { ...client, showJumpIn: false, theme: 'light' })).toBeNull()
		expect(preferencesUpdate(synced, { ...synced, telemetry: false })).toBeNull()
	})

	it('writes every synced setting when syncing turns on', () => {
		const update = preferencesUpdate(client, synced)
		expect(update).toMatchObject({
			appearance: { auto: false, theme: client.theme },
			behavior: { showJumpIn: client.showJumpIn, minimizeApp: client.hideOnProcessStart },
			localization: { locale: client.locale },
		})
	})
})

describe('fromAccount', () => {
	const chosen = {
		appearance: { auto: false, theme: 'oled' },
		behavior: { minimizeApp: true },
		localization: { locale: 'fr-FR' },
	} as const

	it('takes what the account chose', () => {
		expect(fromAccount(synced, chosen).settings).toEqual({
			...synced,
			theme: 'oled',
			hideOnProcessStart: true,
			locale: 'fr-FR',
		})
		expect(fromAccount(synced, { appearance: { auto: true } }).settings.theme).toBe('system')
	})

	it("keeps this device's settings while syncing is off", () => {
		expect(fromAccount(client, chosen)).toEqual({ settings: client, unchosen: null })
	})

	it("keeps and saves this device's value for what the account never chose", () => {
		const local = { ...synced, locale: 'de-DE' }
		const { settings, unchosen } = fromAccount(local, { appearance: { auto: false } })
		expect(settings).toEqual(local)
		expect(unchosen).toMatchObject({
			appearance: { auto: false, theme: client.theme },
			localization: { locale: 'de-DE' },
		})
	})
})
