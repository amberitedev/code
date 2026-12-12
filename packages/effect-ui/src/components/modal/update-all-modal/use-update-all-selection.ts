import * as Schema from 'effect/Schema'

import type {
	UpdateAllItem,
	UpdateAllSelection,
	UpdateAllVersion,
} from './update-all-modal-types.ts'

export const UpdateAllSelectionEntry = Schema.Struct({
	selected: Schema.Boolean,
	versionId: Schema.optional(Schema.String),
})
export type UpdateAllSelectionEntry = typeof UpdateAllSelectionEntry.Type

export const UpdateAllSelectionState = Schema.Record(Schema.String, UpdateAllSelectionEntry)
export type UpdateAllSelectionState = typeof UpdateAllSelectionState.Type

export interface UpdateAllSelectionRow extends UpdateAllItem {
	readonly versions: UpdateAllVersion[]
	readonly version: UpdateAllVersion | undefined
	readonly selected: boolean
}

export interface UpdateAllSelectionSummary {
	readonly rows: ReadonlyArray<UpdateAllSelectionRow>
	readonly availableRows: ReadonlyArray<UpdateAllSelectionRow>
	readonly selections: ReadonlyArray<UpdateAllSelection>
	readonly allSelected: boolean
	readonly indeterminate: boolean
}

const candidateVersions = (item: UpdateAllItem) =>
	item.versions.filter((version) => version.id !== item.currentVersion.id)

/**
 * Reconciles selection state against a fresh list of `items`, preserving existing picks unless
 * `reset` is true.
 */
export function reconcileUpdateAllSelection(
	items: ReadonlyArray<UpdateAllItem>,
	previousState: UpdateAllSelectionState = {},
	reset = false,
): UpdateAllSelectionState {
	const next: Record<string, UpdateAllSelectionEntry> = {}
	for (const item of items) {
		const previous = reset ? undefined : previousState[item.id]
		const versions = candidateVersions(item)
		const version =
			versions.find((candidate) => candidate.id === previous?.versionId) ??
			versions.find((candidate) => candidate.id === item.initialVersionId) ??
			versions[0]

		next[item.id] = {
			selected: previous?.selected ?? item.initiallySelected ?? true,
			...(version !== undefined ? { versionId: version.id } : {}),
		}
	}
	return next
}

/** Derives table rows, concrete selections, and header checkbox flags from `items` and `state`. */
export function getUpdateAllSelectionSummary(
	items: ReadonlyArray<UpdateAllItem>,
	state: UpdateAllSelectionState,
): UpdateAllSelectionSummary {
	const rows: UpdateAllSelectionRow[] = items.map((item) => {
		const versions = candidateVersions(item)
		const selection = state[item.id]
		return {
			...item,
			versions,
			version: versions.find((version) => version.id === selection?.versionId),
			selected: !!selection?.selected && versions.length > 0,
		}
	})
	const availableRows = rows.filter((row) => row.version !== undefined)
	const selections: UpdateAllSelection[] = rows.flatMap((row) =>
		row.selected && row.version
			? [{ id: row.id, projectId: row.project.id, version: row.version }]
			: [],
	)
	const allSelected = availableRows.length > 0 && selections.length === availableRows.length
	const indeterminate = selections.length > 0 && !allSelected
	return { rows, availableRows, selections, allSelected, indeterminate }
}

/** Toggles selection for one item if it has a selectable target version. */
export function selectUpdateAllItem(
	state: UpdateAllSelectionState,
	id: string,
	selected: boolean,
): UpdateAllSelectionState {
	const selection = state[id]
	if (!selection?.versionId) return state
	return { ...state, [id]: { ...selection, selected } }
}

/** Selects or deselects every item that has an available update version. */
export function selectAllUpdateAllItems(
	items: ReadonlyArray<UpdateAllItem>,
	state: UpdateAllSelectionState,
	selected: boolean,
): UpdateAllSelectionState {
	const { availableRows } = getUpdateAllSelectionSummary(items, state)
	let next = state
	for (const row of availableRows) {
		next = selectUpdateAllItem(next, row.id, selected)
	}
	return next
}

/** Picks a target version for `id` (if valid) and marks that row selected. */
export function selectUpdateAllVersion(
	items: ReadonlyArray<UpdateAllItem>,
	state: UpdateAllSelectionState,
	id: string,
	versionId: string,
): UpdateAllSelectionState {
	const selection = state[id]
	const item = items.find((candidate) => candidate.id === id)
	if (!selection || !item || !candidateVersions(item).some((v) => v.id === versionId)) {
		return state
	}
	return { ...state, [id]: { selected: true, versionId } }
}
