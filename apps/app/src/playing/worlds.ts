import type { InstanceWorld } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'

export const WorldFilter = Schema.Literals(['all', 'singleplayer', 'server'])
export type WorldFilter = typeof WorldFilter.Type

const played = (world: InstanceWorld) =>
	world.lastPlayed === null ? 0 : DateTime.toEpochMillis(world.lastPlayed)

/**
 * The worlds and servers the tab lists: of the kind `filter` names, whose name or address holds
 * `search`, the last played first.
 */
export const shownWorlds = <W extends InstanceWorld>(
	worlds: ReadonlyArray<W>,
	search: string,
	filter: WorldFilter,
): ReadonlyArray<W> => {
	const query = search.trim().toLowerCase()
	return worlds
		.filter(
			(world) =>
				filter === 'all' || (filter === 'singleplayer') === (world.kind._tag === 'Singleplayer'),
		)
		.filter(
			(world) =>
				query === '' ||
				world.name.toLowerCase().includes(query) ||
				(world.kind._tag === 'Server' && world.kind.address.toLowerCase().includes(query)),
		)
		.toSorted((a, b) => played(b) - played(a) || a.name.localeCompare(b.name))
}
