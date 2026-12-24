import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { SegmentedControl } from './SegmentedControl.ts'

const Message = UiSchema.TaggedEnum({ Picked: { value: Schema.String } })

const Two = Html.component({
	name: 'Two',
	model: Schema.Struct({}),
	message: Message,
}).make({
	init: () => ({}),
	update: { Picked: ($) => $.model },
	view: (h) =>
		h.div.children(
			['Gamemode', 'Difficulty'].map((label) =>
				SegmentedControl(h, {
					label,
					items: [{ value: 'easy', label: 'Easy' }],
					value: 'easy',
					onSelect: (value) => Message.Picked({ value }),
				}),
			),
		),
})

it.effect('two on one page need no keys', () =>
	Effect.map(HtmlScene.make(Two, {}), (scene) =>
		scene.expect(HtmlLocator.role('tablist', { name: 'Difficulty' })).toExist(),
	),
)
