import type { GameCrash, Process } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'

/** One row of the title bar's tray: a running game, or a crash until it is dismissed. */
export interface TrayKey {
	readonly id: string
	readonly instanceId: string
	readonly name: string
	readonly at: number
	readonly crashed: boolean
}

/** The running games and crashes, newest first. */
export const trayKeys = (
	processes: ReadonlyArray<Process>,
	crashes: ReadonlyArray<GameCrash>,
): ReadonlyArray<TrayKey> =>
	[
		...processes.map((process) => ({
			id: process.processId,
			instanceId: process.instanceId,
			name: process.instanceName,
			at: DateTime.toEpochMillis(process.startTime),
			crashed: false,
		})),
		...crashes.map((crash) => ({
			id: `crash:${crash.instanceId}`,
			instanceId: crash.instanceId,
			name: crash.instanceName,
			at: DateTime.toEpochMillis(crash.at),
			crashed: true,
		})),
	].sort((a, b) => b.at - a.at)

/** What the user made primary, and when the newest game had started then. */
export interface Chosen {
	readonly id: string
	readonly latestStart: number
}

/** When the newest running game started. */
export const latestStart = (keys: ReadonlyArray<TrayKey>) =>
	Math.max(0, ...keys.filter(({ crashed }) => !crashed).map(({ at }) => at))

/**
 * The key the bar shows: the one the user made primary, until it goes or another game starts, else
 * the newest.
 */
export const primaryKey = (keys: ReadonlyArray<TrayKey>, chosen: Chosen | null) =>
	keys.find(({ id }) => id === chosen?.id && latestStart(keys) <= chosen.latestStart) ?? keys[0]
