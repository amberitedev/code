import type { ContentUpdaterVersion } from './use-content-updater-filtering.ts'

export interface ContentUpdaterSelectionState<T extends { readonly id: string }> {
	readonly selectedVersion: T | null
	readonly pendingInitialVersionId: string | undefined
	readonly pinnedInitialVersionId: string | undefined
}

export function initialContentUpdaterSelection<
	T extends { readonly id: string },
>(): ContentUpdaterSelectionState<T> {
	return {
		selectedVersion: null,
		pendingInitialVersionId: undefined,
		pinnedInitialVersionId: undefined,
	}
}

export function selectContentUpdaterVersion<T extends { readonly id: string }>(
	state: ContentUpdaterSelectionState<T>,
	version: T,
): ContentUpdaterSelectionState<T> {
	return { ...state, selectedVersion: version }
}

/**
 * Reconciles selection when the version list arrives or refreshes: updates the selected version
 * reference if replaced, or resolves a deferred initial selection once versions load.
 */
export function syncContentUpdaterVersions<
	T extends Pick<ContentUpdaterVersion, 'id' | 'loaders' | 'game_versions'>,
>(
	state: ContentUpdaterSelectionState<T>,
	newVersions: ReadonlyArray<T>,
	options: {
		readonly currentVersionId: string
		readonly debug?: (message: string, data?: Record<string, unknown>) => void
	},
): {
	readonly state: ContentUpdaterSelectionState<T>
	readonly newlySelected: T | null
} {
	let selectedVersion = state.selectedVersion
	let pendingInitialVersionId = state.pendingInitialVersionId
	let newlySelected: T | null = null

	if (selectedVersion) {
		const updatedVersion = newVersions.find((v) => v.id === selectedVersion?.id)
		if (updatedVersion && updatedVersion !== selectedVersion) {
			selectedVersion = updatedVersion
		}
	}

	if (newVersions.length > 0 && !selectedVersion && pendingInitialVersionId) {
		const pendingFound = newVersions.find((v) => v.id === pendingInitialVersionId)
		options.debug?.('versions watcher: initial selection', {
			pendingInitialVersionId,
			foundPending: !!pendingFound,
			currentVersionId: options.currentVersionId,
			currentInList: newVersions.some((v) => v.id === options.currentVersionId),
			totalVersions: newVersions.length,
			loaderDistribution: [...new Set(newVersions.flatMap((v) => v.loaders))],
			gameVersionDistribution: [...new Set(newVersions.flatMap((v) => v.game_versions))].slice(
				0,
				10,
			),
		})
		const version = pendingFound ?? newVersions[0] ?? null
		selectedVersion = version
		newlySelected = version
		pendingInitialVersionId = undefined
	}

	return {
		state: {
			selectedVersion,
			pendingInitialVersionId,
			pinnedInitialVersionId: state.pinnedInitialVersionId,
		},
		newlySelected,
	}
}

/**
 * Picks the initial version when the modal opens, or defers until the version list arrives.
 */
export function resetContentUpdaterSelection<T extends { readonly id: string }>(
	versions: ReadonlyArray<T>,
	initialVersionId?: string,
	debug?: (message: string, data?: Record<string, unknown>) => void,
): {
	readonly state: ContentUpdaterSelectionState<T>
	readonly newlySelected: T | null
} {
	if (versions.length > 0) {
		const selected =
			(initialVersionId ? versions.find((v) => v.id === initialVersionId) : undefined) ??
			versions[0] ??
			null
		return {
			state: {
				selectedVersion: selected,
				pendingInitialVersionId: undefined,
				pinnedInitialVersionId: initialVersionId,
			},
			newlySelected: selected,
		}
	}

	debug?.('show(): no versions yet, deferring selection', {
		pendingInitialVersionId: initialVersionId,
	})
	return {
		state: {
			selectedVersion: null,
			pendingInitialVersionId: initialVersionId,
			pinnedInitialVersionId: initialVersionId,
		},
		newlySelected: null,
	}
}
