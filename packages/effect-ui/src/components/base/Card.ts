import './Card.css'

import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { IconButton } from './buttons/IconButton.ts'

const scoped = 'data-v-973b457c'

const Message = UiSchema.TaggedEnum({ ToggledCollapsed: {} })

/**
 * The old `.card` panel. `hasHeader` says the `header` slot is filled; `collapsible` adds a
 * button that hides the `default` slot.
 */
export const Card = Html.component({
	name: 'Card',
	props: Schema.Struct({
		collapsible: Schema.optional(Schema.Boolean),
		defaultCollapsed: Schema.optional(Schema.Boolean),
		noAutoBody: Schema.optional(Schema.Boolean),
		hasHeader: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ collapsed: Schema.Boolean }),
	message: Message,
	slots: ['header', 'default'],
}).make({
	init: ($) => ({ collapsed: $.props.defaultCollapsed ?? false }),
	update: ($) => $.evolve({ collapsed: (collapsed) => !collapsed }),
	view: (h, model) => {
		const collapsible = h.props.collapsible ?? false
		return h.div
			.attr(scoped, '')
			.class('card', h.props.class)
			.children(
				(h.props.hasHeader || collapsible) &&
					h.div
						.attr(scoped, '')
						.class('header')
						.children(
							h.slots.header,
							collapsible &&
								h.div
									.attr(scoped, '')
									.class('btn-group')
									.children(
										IconButton(h, { label: 'Toggle details' })
											.attr(scoped, '')
											.on('click', Message.ToggledCollapsed())
											.children(
												DropdownIcon(h)
													.attr(scoped, '')
													.style({ transform: `rotate(${model.collapsed ? 0 : 180}deg)` }),
											),
									),
						),
				!model.collapsed && h.slots.default,
			)
	},
})
