import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { ProvideI18n } from '../../providers/i18n.ts'
import { DropdownFilterValue } from './DropdownFilterBar.ts'
import { ListToolbar } from './ListToolbar.ts'

const intl = makeVIntl(FALLBACK_LOCALE, {})
const Message = UiSchema.TaggedEnum({
	Filtered: { key: Schema.String, values: Schema.Array(Schema.String) },
	ShowedAll: { all: Schema.Boolean },
})

const Host = Html.component({
	name: 'Host',
	model: Schema.Struct({ filters: DropdownFilterValue, all: Schema.Boolean }),
	message: Message,
}).make({
	init: () => ({ filters: {}, all: false }),
	update: {
		Filtered: ($, { key, values }) => $.evolve({ filters: { ...$.model.filters, [key]: values } }),
		ShowedAll: ($, { all }) => $.evolve({ all }),
	},
	view: (h, model) =>
		ProvideI18n(h, {
			props: { intl },
			view: () =>
				ListToolbar(h, {
					key: 'toolbar',
					intl,
					filters: {
						categories: [
							{
								key: 'version',
								label: 'Version',
								options: ['1.21.4', '1.20.1', ...(model.all ? ['25w02a'] : [])].map((value) => ({
									value,
									label: value,
								})),
								searchable: true,
								toggle: { label: 'Show all versions', checked: model.all },
							},
							{ key: 'status', label: 'Status', options: [{ value: 'updates', label: 'Updates' }] },
						],
						quickFilters: [{ key: 'status', value: 'updates', label: 'Updates' }],
						value: model.filters,
						onChange: (key, values) => Message.Filtered({ key, values }),
						onToggle: (_, all) => Message.ShowedAll({ all }),
					},
				}),
		}),
})

const button = (name: string) => HtmlLocator.role('button', { name })
const option = (name: string) => HtmlLocator.role('menuitemcheckbox', { name })

it.effect('a filter is added by searching its options, and cleared from its own button', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.click(button('Add filter'))
		yield* play.keydown(HtmlLocator.role('menuitem', { name: 'Version' }), 'ArrowRight')
		yield* play.click(option('Show all versions'))
		yield* play.type(HtmlLocator.role('searchbox', { name: 'Search...' }), '25w')
		yield* play.expect(option('1.21.4')).toBeAbsent()
		yield* play.click(option('25w02a'))
		yield* play.expect(option('25w02a')).toBeChecked()
		yield* play.click(button('Clear Version filter'))
		yield* play.expect(button('Clear Version filter')).toBeAbsent()
	}).pipe(Effect.provide(TestHost.layer())),
)

it.effect('a quick filter toggles, and its category gets no second button', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.click(button('Updates'))
		yield* play.expect(button('Updates')).toHaveAttribute('aria-pressed', 'true')
		yield* play.expect(button('Clear Status filter')).toBeAbsent()
		yield* play.click(button('Updates'))
		yield* play.expect(button('Updates')).toHaveAttribute('aria-pressed', 'false')
	}).pipe(Effect.provide(TestHost.layer())),
)
