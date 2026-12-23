import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { ProvideI18n } from '../../providers/i18n.ts'
import { SearchableOptions } from './SearchableOptions.ts'

const intl = makeVIntl(FALLBACK_LOCALE, {})
const releases = Array.from({ length: 10 }, (_, index) => `1.${21 - index}`)
const options = [
	{ value: '25w02a', label: '25w02a', hidden: true },
	...releases.map((value) => ({ value, label: value })),
]

const Message = UiSchema.TaggedEnum({ Changed: { values: Schema.Array(Schema.String) } })

const Host = Html.component({
	name: 'Host',
	model: Schema.Array(Schema.String),
	message: Message,
}).make({
	init: () => [],
	update: { Changed: ($, { values }) => $.set(values) },
	view: (h, selected) =>
		ProvideI18n(h, {
			props: { intl },
			view: () =>
				SearchableOptions(h, {
					props: { label: 'Game version', options, selected, grid: true },
					onEmit: { Changed: ({ values }) => Message.Changed({ values }) },
				}),
		}),
})

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('a shift-click picks every version since the last one, then lets them all go', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.click(button('More'))
		yield* play.click(button('1.20'))
		yield* play.fire(button('1.13'), 'click', { shift: true })
		expect(play.root.model()).toEqual(releases.slice(1, 9))
		yield* play.click(button('1.21'))
		yield* play.fire(button('1.13'), 'click', { shift: true })
		expect(play.root.model()).toEqual([])
	}).pipe(Effect.provide(TestHost.layer())),
)

it.effect('a snapshot is found by searching all versions, and removed by its chip', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		const search = HtmlLocator.role('combobox', { name: 'Game version' })
		const snapshot = HtmlLocator.role('option', { name: '25w02a' })
		yield* play.type(search, '25w')
		yield* play.expect(snapshot).toBeAbsent()
		yield* play.click(button('Show all versions'))
		yield* play.click(snapshot)
		expect(play.root.model()).toEqual(['25w02a'])
		yield* play.expect(search).toHaveValue('')
		yield* play.click(button('Remove 25w02a'))
		expect(play.root.model()).toEqual([])
	}).pipe(Effect.provide(TestHost.layer())),
)
