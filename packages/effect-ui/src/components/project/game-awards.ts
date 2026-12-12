import { DateTime } from 'effect'

export interface GameAwardsNominee {
	projectName: string
	year: number
	votingDeadline: Date
	link: string
}

const CREATE_AERONAUTICS_PROJECT_ID = 'oWaK0Q19'

export function getGameAwardsNominee(
	project: { id?: string | null; title?: string | null } | null | undefined,
): GameAwardsNominee | null {
	if (project?.id === CREATE_AERONAUTICS_PROJECT_ID && project.title) {
		return {
			projectName: project.title,
			year: 2026,
			votingDeadline: DateTime.toDate(DateTime.makeUnsafe({ year: 2026, month: 12, day: 10 })),
			link: 'https://modrinth.com/mod/create-aeronautics/vote',
		}
	}

	return null
}
