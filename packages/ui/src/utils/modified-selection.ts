export interface ModifiedSelection<Id> {
	selectedIds: Set<Id>
	anchorId: Id | undefined
}

/** The selection after a click with Shift (a range from the anchor) or Ctrl/Meta (one toggle). */
export function getModifiedSelection<Id>(
	orderedIds: readonly Id[],
	selectedIds: ReadonlySet<Id>,
	clickedId: Id,
	anchorId: Id | undefined,
	modifiers: { readonly shift: boolean; readonly ctrl: boolean; readonly meta: boolean },
): ModifiedSelection<Id> | undefined {
	const clickedIndex = orderedIds.indexOf(clickedId)
	if (clickedIndex === -1 || (!modifiers.shift && !modifiers.ctrl && !modifiers.meta)) {
		return undefined
	}

	const nextSelectedIds = new Set(selectedIds)
	if (modifiers.shift) {
		const anchorIndex = anchorId === undefined ? -1 : orderedIds.indexOf(anchorId)
		const rangeAnchorIndex = anchorIndex === -1 ? clickedIndex : anchorIndex
		const start = Math.min(rangeAnchorIndex, clickedIndex)
		const end = Math.max(rangeAnchorIndex, clickedIndex)
		const shouldSelect = !selectedIds.has(clickedId)

		for (const id of orderedIds.slice(start, end + 1)) {
			if (shouldSelect) {
				nextSelectedIds.add(id)
			} else {
				nextSelectedIds.delete(id)
			}
		}

		return { selectedIds: nextSelectedIds, anchorId: anchorIndex === -1 ? clickedId : undefined }
	}

	if (nextSelectedIds.has(clickedId)) {
		nextSelectedIds.delete(clickedId)
	} else {
		nextSelectedIds.add(clickedId)
	}

	return { selectedIds: nextSelectedIds, anchorId: clickedId }
}
