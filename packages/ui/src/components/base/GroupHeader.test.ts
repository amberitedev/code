import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { ProvideI18n } from '../../providers/i18n.ts'
import { GroupHeader } from './GroupHeader.ts'

const intl = makeVIntl(FALLBACK_LOCALE, {})
const Message = UiSchema.TaggedEnum({
	Renamed: { name: Schema.String },
	Refused: { name: Schema.String },
	Renaming: { renaming: Schema.Boolean },
	Toggled: {},
})

const Host = Html.component({
	name: 'Host',
	props: Schema.Struct({ foldByName: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({
		collapsed: Schema.Boolean,
		name: Schema.String,
		renaming: Schema.Boolean,
		refused: Schema.Array(Schema.String),
	}),
	message: Message,
}).make({
	init: () => ({ collapsed: false, name: 'Group 1', renaming: true, refused: [] }),
	update: {
		Renamed: ($, { name }) => $.evolve({ name }),
		Refused: ($, { name }) => $.evolve({ refused: [...$.model.refused, name] }),
		Renaming: ($, { renaming }) => $.evolve({ renaming }),
		Toggled: ($) => $.evolve({ collapsed: !$.model.collapsed }),
	},
	view: (h, model) =>
		ProvideI18n(h, {
			props: { intl },
			view: () =>
				GroupHeader(h, {
					props: {
						name: model.name,
						count: 3,
						collapsed: model.collapsed,
						foldByName: h.props.foldByName,
						editable: true,
						renaming: model.renaming,
						validate: (name) => name !== '' && name !== 'none',
					},
					onEmit: {
						Toggled: () => Message.Toggled(),
						Renamed: ({ name }) => Message.Renamed({ name }),
						RefusedName: ({ name }) => Message.Refused({ name }),
						Renaming: ({ renaming }) => Message.Renaming({ renaming }),
						MovedUp: () => undefined,
						MovedDown: () => undefined,
						RequestedDelete: () => undefined,
					},
				}),
		}),
})

const field = HtmlLocator.role('textbox', { name: 'Rename' })

it.effect('a new group opens with its name being edited, and can be renamed again later', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.type(field, 'Performance')
		yield* play.keydown(field, 'Enter')
		expect(play.root.model()).toMatchObject({ name: 'Performance', renaming: false, refused: [] })
		yield* play.expect(field).toBeAbsent()
		yield* play.click(HtmlLocator.role('button', { name: 'Rename group' }))
		yield* play.type(field, ' ')
		yield* play.keydown(field, 'Enter')
		yield* play.type(field, 'none')
		yield* play.keydown(field, 'Enter')
		expect(play.root.model()).toMatchObject({
			name: 'Performance',
			renaming: true,
			refused: ['', 'none'],
		})
	}).pipe(Effect.provide(TestHost.layer())),
)

it.effect('with foldByName the name folds the group, but not the click that ends a renaming', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, { foldByName: true })
		const tag = Locator.text('3')
		yield* play.fire(tag, 'pointerdown', {})
		yield* play.fire(field, 'blur', {})
		yield* play.fire(tag, 'click', {})
		expect(play.root.model()).toMatchObject({ collapsed: false, renaming: false })
		yield* play.click(Locator.text('Group 1'))
		expect(play.root.model()).toMatchObject({ collapsed: true, renaming: false })
		yield* play.click(HtmlLocator.role('button', { name: 'Edit group name' }))
		yield* play.expect(field).toExist()
	}).pipe(Effect.provide(TestHost.layer())),
)
