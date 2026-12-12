import { epochMillis, nowMillis } from '../../../utils/clock.ts'
// The fields of upstream's Labrinth projects and users these read. The `@modrinth/api-client` root
// pulls in its client, which this package's options reject.
type ProjectStatus =
	| 'approved'
	| 'archived'
	| 'rejected'
	| 'draft'
	| 'unlisted'
	| 'processing'
	| 'withheld'
	| 'scheduled'
	| 'private'
	| 'unknown'
type Project = {
	status: ProjectStatus
	published: string
	queued?: string | null
	downloads: number
}
type User = {
	campaigns?: {
		pride_26: { last_donated_at: string; has_badge: boolean; has_midas: boolean } | null
	}
}

type ProjectSorting = 'publish_time' | 'queue_time' | 'downloads'
type ProjectStatusPriority = { order: number; sort: ProjectSorting }

const projectStatusPriority: Record<ProjectStatus, ProjectStatusPriority> = {
	approved: { order: 1, sort: 'downloads' },
	scheduled: { order: 1, sort: 'downloads' },
	archived: { order: 2, sort: 'downloads' },
	unlisted: { order: 3, sort: 'downloads' },
	private: { order: 4, sort: 'downloads' },
	processing: { order: 5, sort: 'queue_time' },
	withheld: { order: 6, sort: 'publish_time' },
	rejected: { order: 7, sort: 'publish_time' },
	draft: { order: 8, sort: 'publish_time' },
	unknown: { order: 9, sort: 'publish_time' },
}

function getProjectSortValue(project: Project, sorting: ProjectSorting): number {
	switch (sorting) {
		case 'publish_time':
			return epochMillis(project.published)
		case 'queue_time':
			return epochMillis(project.queued || project.published)
		case 'downloads':
			return project.downloads
	}
}

export function projectUserSorting(first: Project, second: Project): number {
	const firstPriority = projectStatusPriority[first.status] ?? projectStatusPriority.unknown
	const secondPriority = projectStatusPriority[second.status] ?? projectStatusPriority.unknown

	if (firstPriority.order !== secondPriority.order) {
		return firstPriority.order - secondPriority.order
	}
	if (firstPriority.sort !== secondPriority.sort) {
		return 0
	}

	return (
		getProjectSortValue(second, secondPriority.sort) -
		getProjectSortValue(first, firstPriority.sort)
	)
}

const PRIDE_26_MIDAS_DURATION_MS = 30 * 24 * 60 * 60 * 1000

export function hasPride26Badge(user?: User | null): boolean {
	return user?.campaigns?.pride_26?.has_badge === true
}

export function hasActivePride26Midas(user?: User | null, now = nowMillis()): boolean {
	const campaign = user?.campaigns?.pride_26
	if (!campaign?.has_midas) return false

	const donatedAt = Date.parse(campaign.last_donated_at)
	return Number.isFinite(donatedAt) && donatedAt + PRIDE_26_MIDAS_DURATION_MS > now
}
