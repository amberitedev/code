import type { Icon } from '../../../icons/Icon.ts'

/** A search page. `Hit` is upstream's `Labrinth.Search.v3.ResultSearchProject`. */
export interface BrowseSearchResponse<Hit> {
	projectHits: (Hit & {
		installed?: boolean
		installing?: boolean
	})[]
	serverHits: Hit[]
	total_hits: number
	per_page: number
}

export interface BrowseSelectedProject {
	id: string
	name: string
	iconUrl?: string | null
}

/**
 * Where browsing installs to. The old callbacks are the caller's messages `M`; `onBack` and
 * `installSelected` answered whether to go on, which the caller's update now decides.
 */
export interface BrowseInstallContext<M> {
	name: string
	loader: string
	gameVersion: string
	loaderVersion?: string | null
	serverId?: string | null
	upstream?: { project_id?: string | null } | null
	iconSrc?: string | null
	isMedal?: boolean
	/** An href. */
	backUrl: string
	backLabel: string
	heading: string
	warning?: string
	queuedCount?: number
	queuedLabel?: string
	clearQueued?: M
	onBack?: M
	selectedProjects?: BrowseSelectedProject[]
	isInstallingSelected?: boolean
	skipNonEssentialWarnings?: boolean
	installProgress?: {
		completed: number
		total: number
	}
	clearSelected?: M
	discardSelectedAndBack?: M
	installSelected?: M
}

export interface CardAction<M> {
	key: string
	label: string
	icon: Icon
	iconClass?: string
	disabled?: boolean
	color?: 'brand' | 'red' | 'green'
	type?: 'standard' | 'outlined' | 'transparent'
	circular?: boolean
	tooltip?: string
	onClick: M
}

export interface ServerModpackContent<M> {
	name: string
	icon?: string
	onclick?: M
	showCustomModpackTooltip: boolean
}
