import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { NewInstanceTab } from '../playing/components/NewInstanceModal.ts'

const NewInstanceMessage = UiSchema.TaggedEnum({ Opened: { tab: NewInstanceTab }, Closed: {} })

const NewInstanceValue = Schema.Struct({
	/** The tab the modal opened on, while it is open. */
	tab: Schema.NullOr(NewInstanceTab),
	/** Counts each opening, so the modal starts fresh each time and still animates out. */
	run: Schema.Number,
})

/** The creation flow: anything in the App opens it with `$.send(NewInstance, OpenedNewInstance({ tab }))`. */
export const NewInstance = Component.sharedKey({
	name: 'NewInstance',
	schema: NewInstanceValue,
	message: NewInstanceMessage,
	receives: ['Opened', 'Closed'],
})
export const { Opened: OpenedNewInstance, Closed: ClosedNewInstance } = NewInstanceMessage

/** Owns whether the creation modal is open, for everything `view` draws. It adds no element. */
export const ProvideNewInstance = Html.component({
	name: 'NewInstance',
	model: NewInstanceValue,
	message: NewInstanceMessage,
	shares: {
		key: NewInstance,
		value: ({ model }) => model,
		schema: NewInstanceValue,
		receives: ['Opened', 'Closed'],
	},
}).make({
	init: () => ({ tab: null, run: 0 }),
	update: {
		Opened: ($, { tab }) => $.set({ tab, run: $.model.run + 1 }),
		Closed: ($) => $.evolve({ tab: null }),
	},
	parts: () => ({}),
})
