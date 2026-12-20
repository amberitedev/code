import type { SharedInstanceUpdateDiff } from '@amberite/contracts/engine'
import type { AvatarGroupItem } from '@amberite/ui/components/base/AvatarGroup'

export interface ChangedItem extends AvatarGroupItem {
	/** The version it moved to, the one it left, or both for an update. */
	readonly version: string | null
}

const ORDER = ['added', 'updated', 'removed'] as const

const nameOf = (diff: SharedInstanceUpdateDiff) => {
	if (diff.projectName !== null) return diff.projectName
	if (diff.fileName === null) return ''
	// A file name can hold a stray "%" that does not decode.
	try {
		return decodeURIComponent(diff.fileName)
	} catch {
		return diff.fileName
	}
}

/** The projects and files a version changed, added first and removed last, as one group. */
export const changedItems = (
	diffs: ReadonlyArray<SharedInstanceUpdateDiff>,
	icons: ReadonlyMap<string, string | null | undefined>,
): ReadonlyArray<ChangedItem> =>
	ORDER.flatMap((kind) =>
		diffs.flatMap((diff) => {
			if (diff.type !== kind) return []
			const name = nameOf(diff)
			const version =
				kind === 'added'
					? diff.newVersionName
					: kind === 'removed'
						? diff.currentVersionName
						: [diff.currentVersionName, diff.newVersionName].filter(Boolean).join(' → ')
			return [
				{
					// One project can be in a version more than once, such as two removed files of it.
					key: [kind, diff.projectId ?? diff.fileName ?? name, version].join('|'),
					name,
					src: diff.projectId === null ? null : (icons.get(diff.projectId) ?? null),
					version: version || null,
					muted: kind === 'removed',
					highlighted: kind === 'updated',
				},
			]
		}),
	)

/** What a version moved from and to, for one of the changes that is not a mod. */
export const changeOf = (
	diffs: ReadonlyArray<SharedInstanceUpdateDiff>,
	type: 'game_version_updated' | 'loader_updated',
) => {
	const diff = diffs.find((each) => each.type === type)
	return diff && { from: diff.currentVersionName, to: diff.newVersionName }
}

/** Up to two names, or the first and how many more. */
const listed = (names: ReadonlyArray<string>) =>
	names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`

/**
 * A version's name: what it changed, in a line, such as "Added Sodium and 7 more, removed Fabric
 * API". Config files are named only when nothing else changed, to keep it short.
 */
export const changeTitle = (
	diffs: ReadonlyArray<SharedInstanceUpdateDiff>,
	configFiles: number,
) => {
	const game = changeOf(diffs, 'game_version_updated')
	const loader = changeOf(diffs, 'loader_updated')
	const clauses = [
		game?.to && `moved to Minecraft ${game.to}`,
		loader?.to && `switched to ${loader.to}`,
		...ORDER.map((kind) => {
			const names = diffs.filter((diff) => diff.type === kind).map(nameOf)
			return names.length > 0 && `${kind} ${listed(names)}`
		}),
	].filter((clause) => typeof clause === 'string' && clause !== '')
	if (clauses.length === 0 && configFiles > 0)
		clauses.push(`changed ${configFiles} config ${configFiles === 1 ? 'file' : 'files'}`)
	const title = clauses.join(', ') || 'no changes'
	return title[0]!.toUpperCase() + title.slice(1)
}
