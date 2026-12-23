import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const ModalBehaviorValue = Schema.Struct({ noblur: Schema.Boolean })

/** What modals read: `reads: { behavior: { provider: ModalBehavior, optional: true } }`. */
export const ModalBehavior = Component.sharedKey({
	name: 'ModalBehavior',
	schema: ModalBehaviorValue,
})

/**
 * `provideModalBehavior`: every modal in what `view` draws behaves as this says. `noblur` drops
 * the backdrop blur, as the App does when advanced rendering is off. It adds no element.
 */
export const ProvideModalBehavior = Html.component({
	name: 'ModalBehavior',
	props: ModalBehaviorValue,
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	shares: { key: ModalBehavior, value: ({ props }) => props, schema: ModalBehaviorValue },
}).make({
	init: () => null,
	update: ($) => $.model,
	parts: () => ({}),
})
