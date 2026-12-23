import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SettingsTab } from '../settings/message.ts'

const SettingsMessage = UiSchema.TaggedEnum({
	/** Null opens the tab shown last. */
	Opened: { tab: Schema.NullOr(SettingsTab) },
	Selected: { tab: SettingsTab },
	Closed: {},
})

const SettingsValue = Schema.Struct({
	open: Schema.Boolean,
	tab: SettingsTab,
	/** Whether they opened on a given tab, which a phone shows as that tab's page. */
	page: Schema.Boolean,
})

/** The settings: anything in the App opens them with `$.send(Settings, OpenedSettings({ tab }))`. */
export const Settings = Component.sharedKey({
	name: 'Settings',
	schema: SettingsValue,
	message: SettingsMessage,
	receives: ['Opened', 'Selected', 'Closed'],
})
export const {
	Opened: OpenedSettings,
	Selected: SelectedSettingsTab,
	Closed: ClosedSettings,
} = SettingsMessage

/** Owns whether the settings are open, and on which tab, for everything `view` draws. It adds no element. */
export const ProvideSettings = Html.component({
	name: 'Settings',
	model: SettingsValue,
	message: SettingsMessage,
	shares: {
		key: Settings,
		value: ({ model }) => model,
		schema: SettingsValue,
		receives: ['Opened', 'Selected', 'Closed'],
	},
}).make({
	init: () => ({ open: false, tab: 'appearance' as const, page: false }),
	update: {
		Opened: ($, { tab }) => $.set({ open: true, tab: tab ?? $.model.tab, page: tab !== null }),
		Selected: ($, { tab }) => $.evolve({ tab }),
		Closed: ($) => $.evolve({ open: false }),
	},
	parts: () => ({}),
})
