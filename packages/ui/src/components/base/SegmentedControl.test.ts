import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { SegmentedControl } from './SegmentedControl.ts'

const Side = Schema.Literals(['client', 'server', 'both'])
const Message = UiSchema.TaggedEnum({ Picked: { side: Side } })

const Host = Html.component({
	name: 'Host',
	model: Schema.NullOr(Side),
	message: Message,
}).make({
	init: () => null,
	update: { Picked: ($, { side }) => $.set(side) },
	view: (h, value) =>
		SegmentedControl(h, {
			label: 'Side',
			items: [
				{ value: 'client', label: 'Client' },
				{ value: 'server', label: 'Server', disabled: true, tooltip: 'No Core' },
				{ value: 'both', label: 'Both' },
			],
			value,
			onSelect: (side) => Message.Picked({ side }),
		}),
})

const active = Locator.attr('aria-selected', 'true')

it.effect('starts with nothing picked, then shows the pick', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.expect(active).toBeAbsent()
		yield* play.click(HtmlLocator.role('tab', { name: 'Both' }))
		yield* play.expect(active).toHaveAccessibleName('Both')
	}).pipe(Effect.provide(TestHost.layer())),
)
