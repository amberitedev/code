import { expect, test } from 'vite-plus/test'

import { getModifiedSelection } from './modified-selection.ts'

const ids = ['a', 'b', 'c', 'd']
const keys = { shift: false, ctrl: false, meta: false }

test('a plain click changes nothing, so the caller selects as usual', () => {
	expect(getModifiedSelection(ids, new Set(), 'b', undefined, keys)).toBeUndefined()
})

test('ctrl toggles one id and anchors on it', () => {
	expect(
		getModifiedSelection(ids, new Set(['a']), 'c', undefined, { ...keys, ctrl: true }),
	).toEqual({ selectedIds: new Set(['a', 'c']), anchorId: 'c' })
})

test('shift selects from the anchor to the clicked id, or clears that range when it was selected', () => {
	const shift = { ...keys, shift: true }
	expect(getModifiedSelection(ids, new Set(['b']), 'd', 'b', shift)).toEqual({
		selectedIds: new Set(['b', 'c', 'd']),
		anchorId: undefined,
	})
	expect(getModifiedSelection(ids, new Set(['a', 'b', 'c']), 'c', 'a', shift)).toEqual({
		selectedIds: new Set(),
		anchorId: undefined,
	})
})
