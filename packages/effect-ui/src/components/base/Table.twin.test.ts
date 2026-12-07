import OldTable from '@modrinth/ui/src/components/base/Table.vue'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { type SortDirection, Table, type TableColumn } from './Table.ts'

type Row = { readonly id: string; readonly name: string; readonly version: string }

const columns: ReadonlyArray<TableColumn<'name' | 'version'>> = [
	{ key: 'name', label: 'Name', enableSorting: true },
	{ key: 'version', label: 'Version', align: 'right', width: '140px' },
]

const rows: ReadonlyArray<Row> = [
	{ id: '1', name: 'Sodium', version: '0.6.0' },
	{ id: '2', name: 'Lithium', version: '0.14.0' },
]

const InteractiveMessage = UiSchema.TaggedEnum({
	Sorted: { column: Schema.String, direction: Schema.Literals(['asc', 'desc']) },
	Selected: { ids: Schema.Array(Schema.String) },
})

const InteractiveTable = Html.component({
	name: 'InteractiveTable',
	model: Schema.Struct({
		sortColumn: Schema.NullOr(Schema.String),
		sortDirection: Schema.Literals(['asc', 'desc']),
		selectedIds: Schema.Array(Schema.String),
	}),
	message: InteractiveMessage,
}).make({
	init: () => ({ sortColumn: 'name', sortDirection: 'asc' as SortDirection, selectedIds: ['1'] }),
	update: {
		Sorted: ($, { column, direction }) =>
			$.evolve({ sortColumn: column, sortDirection: direction }),
		Selected: ($, { ids }) => $.evolve({ selectedIds: ids }),
	},
	view: (h, model) =>
		Table(h, {
			columns,
			data: rows,
			showSelection: true,
			selectedIds: model.selectedIds,
			onSelect: (ids) => InteractiveMessage.Selected({ ids: ids.map(String) }),
			sortColumn: model.sortColumn ?? undefined,
			sortDirection: model.sortDirection,
			onSort: (column, direction) => InteractiveMessage.Sorted({ column, direction }),
			header: [h.span.class('font-semibold').children('Installed mods')],
		}),
})

test('Table with header, selection, sorting and interactions matches the original', () =>
	twin({
		vue: {
			component: OldTable,
			props: {
				columns,
				data: rows,
				showSelection: true,
				selectedIds: ['1'],
				sortColumn: 'name',
				sortDirection: 'asc',
			},
			slots: {
				header: () => vh('span', { class: 'font-semibold' }, 'Installed mods'),
			},
		},
		effect: (h) => InteractiveTable(h, {}),
		steps: [
			{ click: 'thead th:nth-child(2) > span' },
			{ click: 'tbody tr:nth-child(2) button[role="checkbox"]' },
			{ click: 'thead th:first-child button[role="checkbox"]' },
		],
	}))

test('empty Table matches the original', () =>
	twin({
		vue: {
			component: OldTable,
			props: { columns, data: [] },
		},
		effect: (h) => Table(h, { columns, data: [] }),
	}))

test('Table with custom cells, row-below, auto layout and min width matches the original', () =>
	twin({
		vue: {
			component: OldTable,
			props: {
				columns,
				data: rows,
				tableLayout: 'auto',
				tableMinWidth: '36rem',
				rowClickable: true,
				rowBelowVisible: (_row: Row, index: number) => index === 0,
			},
			slots: {
				'cell-name': ({ row }: { row: Row }) => vh('strong', row.name),
				'row-below': ({ row }: { row: Row }) =>
					vh('div', { class: 'p-2' }, `Details for ${row.name}`),
			},
		},
		effect: (h) =>
			Table(h, {
				columns,
				data: rows,
				tableLayout: 'auto',
				tableMinWidth: '36rem',
				rowClickable: true,
				rowBelowVisible: (_row, index) => index === 0,
				cells: {
					name: ({ row }) => [h.strong.children(row.name)],
				},
				rowBelow: ({ row }) => [h.div.class('p-2').children(`Details for ${row.name}`)],
			}),
	}))
