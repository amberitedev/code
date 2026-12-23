import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { Where } from '@amberite/client-runtime/instances'
import type { Instance, SharedInstanceUpdateDiff } from '@amberite/contracts/engine'
import type { AvatarGroupItem } from '@amberite/ui/components/base/AvatarGroup'

/** Where a share's versions are, and whether they can be restored and deleted from here. */
export interface HistorySource {
	readonly where: Where
	readonly instanceId: string
	readonly editable: boolean
	/** An install holds what a restore would change. */
	readonly installing: boolean
}

/** The server's own share that a Play instance follows. Null for any other instance. */
export const playShareId = (instance: Instance | null | undefined) =>
	instance?.sharedInstance?.role === 'member' && instance.sharedInstance.serverManagerName !== null
		? instance.sharedInstance.id
		: null

/**
 * An instance's history: what its owner pushed from this computer. A Play instance has its
 * server's, read-only, when the user's own Cores (`servers`) hold that server. Any other has none.
 */
export const instanceHistory = (
	instance: Instance | null | undefined,
	servers: ReadonlyArray<ServerOnCore>,
): HistorySource | null => {
	if (instance?.sharedInstance?.role === 'owner')
		return {
			where: { _tag: 'Local' },
			instanceId: instance.id,
			editable: true,
			installing: instance.installStage !== 'installed',
		}
	const share = playShareId(instance)
	// A server that follows an instance reports the instance's share, which is not its own.
	const found =
		share !== null &&
		servers.find(
			({ server }) => server.linkedInstance === null && server.sharedInstanceId === share,
		)
	return found
		? {
				where: { _tag: 'Core', coreId: found.coreId, name: found.coreName },
				instanceId: found.server.serverId,
				editable: false,
				installing: false,
			}
		: null
}

/**
 * A server's history: its own share's, on its Core. One that follows an instance shows what this
 * computer pushed from the instance, read-only, as restoring and pushing happen there.
 */
export const serverHistory = ({ coreId, coreName, server }: ServerOnCore): HistorySource =>
	server.linkedInstance === null
		? {
				where: { _tag: 'Core', coreId, name: coreName },
				instanceId: server.serverId,
				editable: true,
				installing: server.installing,
			}
		: {
				where: { _tag: 'Local' },
				instanceId: server.linkedInstance.id,
				editable: false,
				installing: false,
			}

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
