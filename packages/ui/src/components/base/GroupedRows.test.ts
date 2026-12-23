import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { GroupedRows } from './GroupedRows.ts'

const groups = [
	{ id: 'performance', rows: ['sodium', 'lithium'] },
	{ id: 'ungrouped', rows: ['iris', 'jei'] },
]

const Moved = Schema.Struct({ ids: Schema.Array(Schema.String), group: Schema.String })
const Message = UiSchema.TaggedEnum({ Moved: Moved.fields })

const Host = Html.component({
	name: 'Host',
	props: Schema.Struct({ selected: Schema.Array(Schema.String) }),
	model: Schema.Array(Moved),
	message: Message,
}).make({
	init: () => [],
	update: { Moved: ($, { ids, group }) => $.set([...$.model, { ids, group }]) },
	view: (h) =>
		GroupedRows(h, {
			props: { groups, selected: h.props.selected },
			onEmit: { Moved: ({ ids, group }) => Message.Moved({ ids, group }) },
			view: (rows) =>
				h.div.children(
					groups.map((group) =>
						rows
							.group(h.section.key(group.id), group.id)
							.id(group.id)
							.children(
								group.rows.map((row) => rows.row(h.div.key(row), row).id(row).children(row)),
							),
					),
				),
		}),
})

const at = (id: string) => Locator.attr('id', id)
const dragTo = { data: { 'application/x-amberite-grouped-row': '' } }

it.effect('dragging a selected row moves the selection that is not in the group yet', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Host, { selected: ['jei', 'sodium', 'iris'] })
		yield* play.fire(at('jei'), 'dragstart', {})
		yield* play.drop(at('lithium'), dragTo)
		expect(play.root.model()).toEqual([{ ids: ['iris', 'jei'], group: 'performance' }])
	}).pipe(Effect.provide(TestHost.layer())),
)

it.effect(
	'a row outside the selection moves alone, and nowhere when dropped on its own group',
	() =>
		Effect.gen(function* () {
			const play = yield* HtmlPlay.make(Host, { selected: ['jei'] })
			yield* play.fire(at('sodium'), 'dragstart', {})
			yield* play.drop(at('performance'), dragTo)
			yield* play.fire(at('sodium'), 'dragstart', {})
			yield* play.drop(at('ungrouped'), dragTo)
			expect(play.root.model()).toEqual([{ ids: ['sodium'], group: 'ungrouped' }])
		}).pipe(Effect.provide(TestHost.layer())),
)
