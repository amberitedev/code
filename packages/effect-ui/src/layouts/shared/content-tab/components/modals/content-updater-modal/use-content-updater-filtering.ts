export interface ContentUpdaterVersion {
	readonly id: string
	readonly name: string
	readonly version_number: string
	readonly loaders: ReadonlyArray<string>
	readonly game_versions: ReadonlyArray<string>
}

export interface FilterContentUpdaterVersionsOptions<T extends ContentUpdaterVersion> {
	readonly versions: ReadonlyArray<T>
	readonly searchQuery: string
	readonly isModpack: boolean
	readonly incompatibilityWarningMode: boolean
	readonly hideIncompatibleState: boolean
	readonly selectedVersionId: string | null | undefined
	readonly pinnedInitialVersionId: string | undefined
	readonly currentVersionId: string
	readonly isVersionCompatible: (version: T) => boolean
	readonly debug?: (message: string, data?: Record<string, unknown>) => void
}

export function filterContentUpdaterVersions<T extends ContentUpdaterVersion>({
	versions: sourceVersions,
	searchQuery,
	isModpack,
	incompatibilityWarningMode,
	hideIncompatibleState,
	selectedVersionId,
	pinnedInitialVersionId,
	currentVersionId,
	isVersionCompatible,
	debug,
}: FilterContentUpdaterVersionsOptions<T>): T[] {
	let versions = [...sourceVersions]

	if (searchQuery) {
		const query = searchQuery.toLowerCase()
		versions = versions.filter(
			(v) =>
				v.name.toLowerCase().includes(query) ||
				v.version_number.toLowerCase().includes(query) ||
				(incompatibilityWarningMode &&
					[...v.loaders, ...v.game_versions].some((value) => value.toLowerCase().includes(query))),
		)
	}

	const beforeFilterCount = versions.length
	if (!incompatibilityWarningMode && !isModpack && hideIncompatibleState) {
		versions = versions.filter(
			(version) =>
				version.id === currentVersionId ||
				version.id === selectedVersionId ||
				version.id === pinnedInitialVersionId ||
				isVersionCompatible(version),
		)
	}

	debug?.('filteredVersions computed', {
		totalVersions: sourceVersions.length,
		afterSearchFilter: beforeFilterCount,
		afterCompatibilityFilter: versions.length,
		hiddenByCompatibility: beforeFilterCount - versions.length,
		hideIncompatible: hideIncompatibleState,
		filteringCompatibility: !isModpack && hideIncompatibleState,
	})

	return versions
}
