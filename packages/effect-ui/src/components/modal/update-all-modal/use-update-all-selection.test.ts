import { describe, expect, test } from 'vite-plus/test'

import type { UpdateAllItem } from './update-all-modal-types.ts'
import {
	getUpdateAllSelectionSummary,
	reconcileUpdateAllSelection,
	selectAllUpdateAllItems,
	selectUpdateAllItem,
	selectUpdateAllVersion,
} from './use-update-all-selection.ts'

const items: ReadonlyArray<UpdateAllItem> = [
	{
		id: 'a',
		project: { id: 'p-a', title: 'Sodium' },
		currentVersion: { id: 'v1', version_number: '1.0.0' },
		versions: [
			{ id: 'v1', version_number: '1.0.0' },
			{ id: 'v2', version_number: '2.0.0' },
			{ id: 'v3', version_number: '3.0.0' },
		],
		initialVersionId: 'v3',
	},
	{
		id: 'b',
		project: { id: 'p-b', title: 'Lithium' },
		currentVersion: { id: 'b1', version_number: '1.0.0' },
		versions: [{ id: 'b2', version_number: '2.0.0' }],
		initiallySelected: false,
	},
	{
		id: 'c',
		project: { id: 'p-c', title: 'UpToDate' },
		currentVersion: { id: 'c1', version_number: '1.0.0' },
		versions: [{ id: 'c1', version_number: '1.0.0' }],
	},
]

describe('use-update-all-selection', () => {
	test('reconciles initial versions excluding currentVersion and derives summary flags', () => {
		const state = reconcileUpdateAllSelection(items)
		const summary = getUpdateAllSelectionSummary(items, state)

		expect(summary.availableRows.map((row) => row.id)).toEqual(['a', 'b'])
		expect(summary.rows[0]?.version?.id).toBe('v3')
		expect(summary.rows[2]?.selected).toBe(false)
		expect(summary.selections).toEqual([
			{ id: 'a', projectId: 'p-a', version: { id: 'v3', version_number: '3.0.0' } },
		])
		expect(summary.allSelected).toBe(false)
		expect(summary.indeterminate).toBe(true)
	})

	test('selectItem, selectAll, selectVersion, reconcile preserve and reset work as expected', () => {
		let state = reconcileUpdateAllSelection(items)
		state = selectUpdateAllVersion(items, state, 'b', 'b2')
		let summary = getUpdateAllSelectionSummary(items, state)
		expect(summary.allSelected).toBe(true)
		expect(summary.indeterminate).toBe(false)

		state = selectUpdateAllVersion(items, state, 'a', 'v2')
		const preserved = reconcileUpdateAllSelection(items, state)
		expect(preserved.a?.versionId).toBe('v2')

		const reset = reconcileUpdateAllSelection(items, state, true)
		expect(reset.a?.versionId).toBe('v3')
		expect(reset.b?.selected).toBe(false)

		state = selectAllUpdateAllItems(items, state, false)
		summary = getUpdateAllSelectionSummary(items, state)
		expect(summary.selections).toEqual([])
		expect(summary.allSelected).toBe(false)
		expect(summary.indeterminate).toBe(false)

		// Selecting an item with no available version is a no-op
		const unchanged = selectUpdateAllItem(state, 'c', true)
		expect(unchanged).toBe(state)
	})
})
