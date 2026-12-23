import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SettingsTab } from '../settings/message.ts'

const SettingsMessage = UiSchema.TaggedEnum({ Opened: { tab: SettingsTab }, Closed: {} })

const SettingsValue = Schema.Struct({ open: Schema.Boolean, tab: SettingsTab })

/** The settings: anything in the App opens them with `$.send(Settings, OpenedSettings({ tab }))`. */
export const Settings = Component.sharedKey({
	name: 'Settings',
	schema: SettingsValue,
	message: SettingsMessage,
	receives: ['Opened', 'Closed'],
})
export const { Opened: OpenedSettings, Closed: ClosedSettings } = SettingsMessage

/** Owns whether the settings are open, and on which tab, for everything `view` draws. It adds no element. */
export const ProvideSettings = Html.component({
	name: 'Settings',
	model: SettingsValue,
	message: SettingsMessage,
	shares: {
		key: Settings,
		value: ({ model }) => model,
		schema: SettingsValue,
		receives: ['Opened', 'Closed'],
	},
}).make({
	init: () => ({ open: false, tab: 'appearance' as const }),
	update: {
		Opened: ($, { tab }) => $.set({ open: true, tab }),
		Closed: ($) => $.evolve({ open: false }),
	},
	parts: () => ({}),
})
