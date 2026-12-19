// noinspection JSUnusedGlobalSymbols

export const isApproved = (project: { status: string } | null | undefined) => {
	return project && APPROVED_PROJECT_STATUSES.includes(project.status)
}

export const isListed = (project: { status: string } | null | undefined) => {
	return project && LISTED_PROJECT_STATUSES.includes(project.status)
}

export const isUnlisted = (project: { status: string } | null | undefined) => {
	return project && UNLISTED_PROJECT_STATUSES.includes(project.status)
}

export const isPrivate = (project: { status: string } | null | undefined) => {
	return project && PRIVATE_PROJECT_STATUSES.includes(project.status)
}

export const isRejected = (project: { status: string } | null | undefined) => {
	return project && REJECTED_PROJECT_STATUSES.includes(project.status)
}

export const isUnderReview = (project: { status: string } | null | undefined) => {
	return project && UNDER_REVIEW_PROJECT_STATUSES.includes(project.status)
}

export const isDraft = (project: { status: string } | null | undefined) => {
	return project && DRAFT_PROJECT_STATUSES.includes(project.status)
}

export const showDownloadCount = (project: { status: string } | null | undefined) => {
	return project && !['draft', 'processing', 'rejected'].includes(project.status)
}

export const APPROVED_PROJECT_STATUSES = ['approved', 'archived', 'unlisted', 'private']
export const LISTED_PROJECT_STATUSES = ['approved', 'archived']
export const UNLISTED_PROJECT_STATUSES = ['unlisted', 'withheld']
export const PRIVATE_PROJECT_STATUSES = ['private', 'rejected', 'processing']
export const REJECTED_PROJECT_STATUSES = ['rejected', 'withheld']
export const UNDER_REVIEW_PROJECT_STATUSES = ['processing']
export const DRAFT_PROJECT_STATUSES = ['draft']

export type GameVersionTag = {
	version: string
	version_type: string
	date: string
	major: boolean
}

export type DisplayProjectType =
	| 'mod'
	| 'plugin'
	| 'datapack'
	| 'resourcepack'
	| 'modpack'
	| 'shader'
	| 'server'
	| 'project'

export type PlatformTag = {
	icon: string
	name: string
	supported_project_types: DisplayProjectType[]
}

export type VersionDisplayGroup = {
	label: string
	versions: string[]
}

export function getVersionsToDisplay(
	project: { game_versions: string[] },
	allGameVersions: GameVersionTag[],
) {
	return formatVersionsForDisplay(project.game_versions.slice(), allGameVersions)
}

export function formatVersionsForDisplay(
	gameVersions: string[],
	allGameVersions: GameVersionTag[],
) {
	return getVersionGroupsForDisplay(gameVersions, allGameVersions).map((group) => group.label)
}

type GameVersionLookup = {
	length: number
	indices: Record<string, number>
	releaseDates: Map<string, string>
	latestSnapshotDates: Map<string, number>
	allSnapshots: GameVersionTag[]
	allLegacy: GameVersionTag[]
	legacyVersions: Set<string>
	allReleasesGrouped: VersionRange[]
}

// The game version list is long and the same array is passed for every project and version on a
// page, so everything derived from it alone is built once per array.
const gameVersionLookups = new WeakMap<GameVersionTag[], GameVersionLookup>()

function getGameVersionLookup(allGameVersions: GameVersionTag[]): GameVersionLookup {
	const cached = gameVersionLookups.get(allGameVersions)
	if (cached && cached.length === allGameVersions.length) {
		return cached
	}

	const allVersions = allGameVersions.slice()
	const allSnapshots = allVersions.filter((version) => version.version_type === 'snapshot')
	const allReleases = allVersions.filter((version) => version.version_type === 'release')
	const allLegacy = allVersions.filter(
		(version) => version.version_type !== 'snapshot' && version.version_type !== 'release',
	)

	const indices: Record<string, number> = {}
	allVersions.forEach((gameVersion, index) => {
		indices[gameVersion.version] = index
	})

	const releaseDates = new Map<string, string>()
	for (const release of allReleases) {
		if (!releaseDates.has(release.version)) {
			releaseDates.set(release.version, release.date)
		}
	}

	const latestSnapshotDates = new Map<string, number>()
	for (const snapshot of allSnapshots) {
		const date = Date.parse(snapshot.date)
		const latest = latestSnapshotDates.get(snapshot.version) ?? -Infinity
		latestSnapshotDates.set(snapshot.version, date > latest ? date : latest)
	}

	const lookup: GameVersionLookup = {
		length: allGameVersions.length,
		indices,
		releaseDates,
		latestSnapshotDates,
		allSnapshots,
		allLegacy,
		legacyVersions: new Set(allLegacy.map((version) => version.version)),
		allReleasesGrouped: groupVersions(
			allReleases.map((release) => release.version),
			false,
		),
	}
	gameVersionLookups.set(allGameVersions, lookup)
	return lookup
}

export function getVersionGroupsForDisplay(
	gameVersions: string[],
	allGameVersions: GameVersionTag[],
): VersionDisplayGroup[] {
	const inputVersions = gameVersions.slice()
	const {
		indices,
		releaseDates,
		latestSnapshotDates,
		allSnapshots,
		allLegacy,
		legacyVersions,
		allReleasesGrouped,
	} = getGameVersionLookup(allGameVersions)

	inputVersions.sort((a, b) => (indices[a] ?? NaN) - (indices[b] ?? NaN))

	const releaseVersions = inputVersions.filter((projVer) => releaseDates.has(projVer))

	const latestRelease = releaseVersions[0]
	const dateString = latestRelease === undefined ? undefined : releaseDates.get(latestRelease)

	const latestReleaseVersionDate = dateString ? Date.parse(dateString) : 0
	const latestSnapshot = inputVersions.find((projVer) => {
		const snapshotDate = latestSnapshotDates.get(projVer)
		return (
			snapshotDate !== undefined &&
			(!latestReleaseVersionDate || latestReleaseVersionDate < snapshotDate)
		)
	})

	const projectVersionsGrouped = groupVersions(releaseVersions, true)

	const releaseVersionsAsRanges: VersionDisplayGroup[] = projectVersionsGrouped.map(
		({ major, minor }) => {
			const versions = minor.map((minorVersion) => formatMinecraftMinorVersion(major, minorVersion))
			// groupVersions never makes an empty range.
			const first = formatMinecraftMinorVersion(major, minor[0] ?? 0)

			if (minor.length === 1) {
				return { label: first, versions }
			}

			const range = allReleasesGrouped.find((x) => x.major === major)

			if (range?.minor.every((value, index) => value === minor[index])) {
				return { label: `${major}.x`, versions }
			}

			return {
				label: `${first}–${formatMinecraftMinorVersion(major, minor.at(-1) ?? 0)}`,
				versions,
			}
		},
	)

	const legacyVersionsAsRanges = groupConsecutiveIndices(
		inputVersions.filter((projVer) => legacyVersions.has(projVer)),
		allLegacy,
	)

	let output: VersionDisplayGroup[] = [...legacyVersionsAsRanges]

	// show all snapshots if there's no release versions
	if (releaseVersionsAsRanges.length === 0) {
		const snapshotVersions = inputVersions.filter((projVer) => latestSnapshotDates.has(projVer))
		const snapshotVersionsAsRanges =
			snapshotVersions.length > 3
				? groupConsecutiveIndices(snapshotVersions, allSnapshots)
				: snapshotVersions.map((version) => ({ label: version, versions: [version] }))
		output = [...snapshotVersionsAsRanges, ...output]
	} else {
		output = [...releaseVersionsAsRanges, ...output]
	}

	if (releaseVersionsAsRanges.length > 0 && latestSnapshot) {
		output = [{ label: latestSnapshot, versions: [latestSnapshot] }, ...output]
	}
	return output
}

const mcVersionRegex = /^([0-9]+.[0-9]+)(.[0-9]+)?$/

type VersionRange = {
	major: string
	minor: number[]
}

function groupVersions(versions: string[], consecutive = false) {
	return versions
		.slice()
		.reverse()
		.reduce<VersionRange[]>((ranges, version) => {
			const [, majorVersion, minorVersion] = version.match(mcVersionRegex) ?? []

			if (majorVersion !== undefined) {
				const minorNumeric = minorVersion ? parseInt(minorVersion.replace('.', '')) : 0

				const prevInRange = ranges.find(
					(x) => x.major === majorVersion && (!consecutive || x.minor.at(-1) === minorNumeric - 1),
				)
				if (prevInRange) {
					prevInRange.minor.push(minorNumeric)
					return ranges
				}

				return [...ranges, { major: majorVersion, minor: [minorNumeric] }]
			}

			return ranges
		}, [])
		.reverse()
}

function groupConsecutiveIndices(
	versions: string[],
	referenceList: GameVersionTag[],
): VersionDisplayGroup[] {
	if (!versions || versions.length === 0) {
		return []
	}

	const referenceMap = new Map<string, number>()
	referenceList.forEach((item, index) => {
		referenceMap.set(item.version, index)
	})
	const indexOf = (version: string | undefined) =>
		version === undefined ? NaN : (referenceMap.get(version) ?? NaN)

	const sortedList = versions.slice().sort((a, b) => indexOf(a) - indexOf(b))

	const ranges: VersionDisplayGroup[] = []
	let rangeStartIndex = 0

	for (let i = 1; i <= sortedList.length; i++) {
		if (i === sortedList.length || indexOf(sortedList[i]) !== indexOf(sortedList[i - 1]) + 1) {
			const members = sortedList.slice(rangeStartIndex, i)
			ranges.push({
				label: validateRange(`${members[members.length - 1]}–${members[0]}`),
				versions: members,
			})
			rangeStartIndex = i
		}
	}

	return ranges
}

function validateRange(range: string): string {
	switch (range) {
		case 'rd-132211–b1.8.1':
			return 'All legacy versions'
		case 'a1.0.4–b1.8.1':
			return 'All alpha and beta versions'
		case 'a1.0.4–a1.2.6':
			return 'All alpha versions'
		case 'b1.0–b1.8.1':
			return 'All beta versions'
		case 'rd-132211–inf20100618':
			return 'All pre-alpha versions'
	}
	const [start, end] = range.split('–')
	if (start !== undefined && start === end) {
		return start
	}
	return range
}

function formatMinecraftMinorVersion(major: string, minor: number): string {
	return minor === 0 ? major : `${major}.${minor}`
}
