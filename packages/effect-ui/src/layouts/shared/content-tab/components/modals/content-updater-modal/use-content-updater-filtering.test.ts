import { describe, expect, test } from 'vite-plus/test'

import {
	type ContentUpdaterVersion,
	filterContentUpdaterVersions,
} from './use-content-updater-filtering.ts'
import {
	initialContentUpdaterSelection,
	resetContentUpdaterSelection,
	selectContentUpdaterVersion,
	syncContentUpdaterVersions,
} from './use-content-updater-selection.ts'

const v = (
	id: string,
	name: string,
	version_number: string,
	loaders: string[],
	game_versions: string[],
): ContentUpdaterVersion => ({ id, name, version_number, loaders, game_versions })

const versions = [
	v('cur', 'Current Build', '1.0.0', ['fabric'], ['1.21.1']),
	v('compat', 'Compatible Update', '1.1.0', ['fabric'], ['1.21.1']),
	v('incompat', 'Forge Only', '2.0.0', ['forge'], ['1.20.1']),
	v('pinned', 'Pinned Build', '1.2.0', ['neoforge'], ['1.21.4']),
]

describe('filterContentUpdaterVersions', () => {
	test('hides incompatible versions except current, selected, and pinned', () => {
		const filtered = filterContentUpdaterVersions({
			versions,
			searchQuery: '',
			isModpack: false,
			incompatibilityWarningMode: false,
			hideIncompatibleState: true,
			selectedVersionId: null,
			pinnedInitialVersionId: 'pinned',
			currentVersionId: 'cur',
			isVersionCompatible: (item) => item.id === 'compat',
		})
		expect(filtered.map((item) => item.id)).toEqual(['cur', 'compat', 'pinned'])
	})

	test('searches loaders and game versions only in incompatibilityWarningMode', () => {
		const normal = filterContentUpdaterVersions({
			versions,
			searchQuery: 'forge',
			isModpack: false,
			incompatibilityWarningMode: false,
			hideIncompatibleState: false,
			selectedVersionId: null,
			pinnedInitialVersionId: undefined,
			currentVersionId: 'cur',
			isVersionCompatible: () => true,
		})
		expect(normal.map((item) => item.id)).toEqual(['incompat'])

		const warning = filterContentUpdaterVersions({
			versions,
			searchQuery: '1.21.4',
			isModpack: false,
			incompatibilityWarningMode: true,
			hideIncompatibleState: true,
			selectedVersionId: null,
			pinnedInitialVersionId: undefined,
			currentVersionId: 'cur',
			isVersionCompatible: () => false,
		})
		expect(warning.map((item) => item.id)).toEqual(['pinned'])
	})
})

describe('content updater selection', () => {
	test('defers initial selection until versions arrive and refreshes selected reference', () => {
		const deferred = resetContentUpdaterSelection<ContentUpdaterVersion>([], 'compat')
		expect(deferred.state.selectedVersion).toBeNull()
		expect(deferred.state.pendingInitialVersionId).toBe('compat')
		expect(deferred.newlySelected).toBeNull()

		const synced = syncContentUpdaterVersions(deferred.state, versions, {
			currentVersionId: 'cur',
		})
		expect(synced.state.selectedVersion?.id).toBe('compat')
		expect(synced.newlySelected?.id).toBe('compat')
		expect(synced.state.pendingInitialVersionId).toBeUndefined()

		const refreshedCompat = { ...versions[1]!, name: 'Renamed' }
		const refreshed = syncContentUpdaterVersions(
			selectContentUpdaterVersion(
				initialContentUpdaterSelection<ContentUpdaterVersion>(),
				versions[1]!,
			),
			[refreshedCompat],
			{ currentVersionId: 'cur' },
		)
		expect(refreshed.state.selectedVersion).toBe(refreshedCompat)
	})
})
