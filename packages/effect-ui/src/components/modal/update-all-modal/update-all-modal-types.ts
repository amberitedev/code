// The fields of upstream's `Labrinth.Versions.v2.Version` and `Labrinth.Projects.v2.Project` the
// modal reads. The `@modrinth/api-client` root pulls in its client, which this package's options
// reject, so effect-ui names only the fields it needs.

export type UpdateAllVersion = {
	id: string
	version_number: string
	version_type?: 'release' | 'beta' | 'alpha'
	changelog?: string
}

export interface UpdateAllItem {
	id: string
	project: { id: string; title: string; icon_url?: string | null }
	currentVersion: { id: string; version_number: string }
	/** Compatible update candidates, in preferred order. */
	versions: UpdateAllVersion[]
	initialVersionId?: string
	initiallySelected?: boolean
}

export interface UpdateAllSelection {
	id: string
	projectId: string
	version: UpdateAllVersion
}
