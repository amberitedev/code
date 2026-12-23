import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { describe, expect, test } from 'vite-plus/test'

import { Table, toggleTableRowSelection } from './Table.ts'

const Sorted = UiSchema.TaggedEnum({ Sorted: { column: Schema.String } })

const Players = Html.component({
	name: 'Players',
	model: Schema.String,
	message: Sorted,
}).make({
	init: () => 'name',
	update: { Sorted: ($, { column }) => $.set(column) },
	view: (h, sortColumn) =>
		Table(h, {
			columns: [
				{ key: 'name', label: 'Name', enableSorting: true },
				{ key: 'joined', label: 'Joined', enableSorting: true },
			],
			data: [],
			tableLayout: 'auto',
			sortColumn,
			onSort: (column) => Sorted.Sorted({ column }),
		}),
})

const arrows = Locator.tag('svg').pipe(Locator.inside(HtmlLocator.role('columnheader')))

it.effect('every sortable header keeps an arrow of room, whichever column is sorted', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(Players, {})
		yield* play.expect(arrows).toHaveCount(2)
		yield* play.click(HtmlLocator.role('columnheader', { name: 'Joined' }))
		yield* play.expect(arrows).toHaveCount(2)
	}).pipe(Effect.provide(TestHost.layer())),
)

describe('toggleTableRowSelection', () => {
	const ids = ['a', 'b', 'c', 'd', 'e']

	test('toggles a single row and sets anchor', () => {
		const selected = toggleTableRowSelection(ids, [], undefined, 'b', true, false)
		expect(selected).toEqual({ selectedIds: ['b'], anchorId: 'b' })

		const deselected = toggleTableRowSelection(ids, ['b', 'c'], 'c', 'b', false, false)
		expect(deselected).toEqual({ selectedIds: ['c'], anchorId: 'b' })
	})

	test('selects and deselects ranges with Shift-click in either direction', () => {
		const forward = toggleTableRowSelection(ids, ['b'], 'b', 'd', true, true)
		expect(forward).toEqual({ selectedIds: ['b', 'c', 'd'], anchorId: 'd' })

		const backwardDeselect = toggleTableRowSelection(
			ids,
			['a', 'b', 'c', 'd', 'e'],
			'd',
			'b',
			false,
			true,
		)
		expect(backwardDeselect).toEqual({ selectedIds: ['a', 'e'], anchorId: 'b' })
	})
})
