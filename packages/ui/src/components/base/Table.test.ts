import { describe, expect, test } from 'vite-plus/test'

import { toggleTableRowSelection } from './Table.ts'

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
