import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { SortMenu, type SortMode } from './SortMenu.ts'

const fields = [
	{ value: 'name', label: 'Name', kind: 'alphabetical' },
	{ value: 'added', label: 'Date added', kind: 'date' },
] as const

const Mode = Schema.Struct({
	field: Schema.Literals(['name', 'added']),
	direction: Schema.Literals(['asc', 'desc']),
})
const Message = UiSchema.TaggedEnum({ Sorted: { mode: Mode } })

const Host = Html.component({ name: 'Host', model: Mode, message: Message }).make({
	init: (): SortMode<'name' | 'added'> => ({ field: 'name', direction: 'desc' }),
	update: { Sorted: ($, { mode }) => $.set(mode) },
	view: (h, value) =>
		SortMenu(h, {
			intl: makeVIntl(FALLBACK_LOCALE, {}),
			key: 'sort',
			fields,
			value,
			onSort: (mode) => Message.Sorted({ mode }),
		}),
})

const trigger = (name: string) => HtmlLocator.role('button', { name })
const choice = (name: string) => HtmlLocator.role('menuitemradio', { name })

it.effect('a new field starts in its own direction, and the menu stays open to change it', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.click(trigger('Sort: Name, Z-A'))
		yield* play.click(choice('Date added'))
		yield* play.expect(trigger('Sort: Date added, Newest first')).toExist()
		yield* play.click(choice('Oldest first'))
		yield* play.expect(trigger('Sort: Date added, Oldest first')).toExist()
	}).pipe(Effect.provide(TestHost.layer())),
)
