import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SettingsSection } from './instanceSettings.ts'

const OpenMessage = UiSchema.TaggedEnum({
	Opened: { section: Schema.optional(SettingsSection) },
	Closed: {},
})

const OpenValue = Schema.Struct({
	open: Schema.Boolean,
	/** The page asked for. Without one, a phone starts on the list of pages. */
	section: Schema.optional(SettingsSection),
	/** Counts each opening, so the settings start from the instance each time. */
	run: Schema.Number,
})

/**
 * The settings of the instance whose page this is: its header and its tabs open them with
 * `$.send(InstanceSettings, OpenedInstanceSettings({ section }))`, or with no section for the first.
 */
export const InstanceSettings = Component.sharedKey({
	name: 'InstanceSettings',
	schema: OpenValue,
	message: OpenMessage,
	receives: ['Opened', 'Closed'],
})
export const { Opened: OpenedInstanceSettings, Closed: ClosedInstanceSettings } = OpenMessage

/** Owns whether an instance page's settings are open, for everything `view` draws. It adds no element. */
export const ProvideInstanceSettings = Html.component({
	name: 'InstanceSettings',
	model: OpenValue,
	message: OpenMessage,
	shares: {
		key: InstanceSettings,
		value: ({ model }) => model,
		schema: OpenValue,
		receives: ['Opened', 'Closed'],
	},
}).make({
	init: () => ({ open: false, run: 0 }),
	update: {
		Opened: ($, { section }) => $.set({ open: true, section, run: $.model.run + 1 }),
		Closed: ($) => $.evolve({ open: false }),
	},
	parts: () => ({}),
})
