import type { World } from '@amberite/contracts/engine'
import { storageAtom } from '@amberite/effect-ui/composables/use-storage'
import { Schema } from 'effect'
import { UiAtom } from 'effect/ui'

const InstancePins = Schema.Struct({
	/** Row keys in the order the user dragged them. */
	pinned: Schema.Array(Schema.String),
	/** When a row that is not in the instance's own server list was last joined from this App. */
	joined: Schema.Record(Schema.String, Schema.String),
})
type InstancePins = typeof InstancePins.Type

const AllPins = Schema.Record(Schema.String, InstancePins)
export type WorldPins = typeof AllPins.Type

const NO_PINS: InstancePins = { pinned: [], joined: {} }

/**
 * What the Worlds tab remembers about each instance across restarts: which rows are pinned to the
 * top and in what order. Rows are named by key, so a key whose row is gone is simply never shown.
 * Read it with `reads: { pins: WorldPinsKey }`, write it with `WorldPinsKey.set(next)`.
 */
export const WorldPinsKey = UiAtom.share(storageAtom('instance-worlds-pins', AllPins, {}), {
	name: 'WorldPins',
})

/** The key a world or server from the instance's own list is pinned under. */
export function worldPinKey(world: World) {
	return world.type === 'singleplayer' ? `world:${world.path}` : `server:${world.address}`
}

const update = (
	pins: WorldPins,
	instanceId: string,
	change: (current: InstancePins) => InstancePins,
): WorldPins => ({ ...pins, [instanceId]: change(pins[instanceId] ?? NO_PINS) })

/** The instance's pinned row keys, in order. */
export const pinnedKeys = (pins: WorldPins, instanceId: string) => pins[instanceId]?.pinned ?? []

/** The pins with the instance's pinned keys replaced, after a drag. */
export const setPinned = (pins: WorldPins, instanceId: string, keys: ReadonlyArray<string>) =>
	update(pins, instanceId, (current) => ({ ...current, pinned: keys }))

/** Pins a row at the end of the pinned rows, or unpins it. */
export const togglePin = (pins: WorldPins, instanceId: string, key: string) => {
	const pinned = pinnedKeys(pins, instanceId)
	return setPinned(
		pins,
		instanceId,
		pinned.includes(key) ? pinned.filter((pinnedKey) => pinnedKey !== key) : [...pinned, key],
	)
}

/** When the row was last joined from this App, as an ISO date. */
export const lastJoined = (pins: WorldPins, instanceId: string, key: string) =>
	pins[instanceId]?.joined[key]

/** The pins with the row marked joined `at` (an ISO date). */
export const markJoined = (pins: WorldPins, instanceId: string, key: string, at: string) =>
	update(pins, instanceId, (current) => ({ ...current, joined: { ...current.joined, [key]: at } }))
