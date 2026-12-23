import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { ProvideI18n } from '../../providers/i18n.ts'
import { NestedFilterChips } from './NestedFilterChips.ts'

const intl = makeVIntl(FALLBACK_LOCALE, {})
const options = [
	{
		value: 'minigame',
		label: 'Minigames',
		options: [
			{ value: 'bedwars', label: 'Bedwars' },
			{ value: 'parkour', label: 'Parkour' },
			{ value: 'skyblock', label: 'Skyblock' },
		],
	},
	{
		value: 'survival',
		label: 'Survival',
		options: [{ value: 'hardcore', label: 'Hardcore' }],
	},
]

const Message = UiSchema.TaggedEnum({ Changed: { values: Schema.Array(Schema.String) } })

const Host = Html.component({
	name: 'Host',
	model: Schema.Array(Schema.String),
	message: Message,
}).make({
	init: () => ['survival'],
	update: { Changed: ($, { values }) => $.set(values) },
	view: (h, selected) =>
		ProvideI18n(h, {
			props: { intl },
			view: () =>
				NestedFilterChips(h, {
					props: { options, selected },
					onEmit: { Changed: ({ values }) => Message.Changed({ values }) },
				}),
		}),
})

const button = (name: string | RegExp) => HtmlLocator.role('button', { name })

it.effect('turning one narrower option off keeps the others, and the option clears them all', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.click(button('Minigames'))
		expect(play.root.model()).toEqual(['survival', 'minigame'])
		yield* play.click(button('Show Minigames options'))
		yield* play.click(button('Parkour'))
		expect(play.root.model()).toEqual(['survival', 'bedwars', 'skyblock'])
		const parent = button(/^Minigames ?2\/3$/)
		yield* play.expect(parent).toHaveAttribute('aria-pressed', 'mixed')
		yield* play.click(parent)
		expect(play.root.model()).toEqual(['survival'])
	}).pipe(Effect.provide(TestHost.layer())),
)
