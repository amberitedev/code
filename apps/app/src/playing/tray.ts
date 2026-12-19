import type { GameCrash, Process } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'

/** One key in the title bar's tray: a running game, or a crash until it is dismissed. */
export interface TrayKey {
	readonly id: string
	readonly instanceId: string
	readonly name: string
	readonly at: number
	/** When the game started, or null for a crash. */
	readonly startedAt: number | null
}

/** Newest first, except the key the user chose leads while it is still there. */
export const trayKeys = (
	processes: ReadonlyArray<Process>,
	crashes: ReadonlyArray<GameCrash>,
	chosen: string | null,
): Array<TrayKey> => {
	const keys = [
		...processes.map((process) => {
			const at = DateTime.toEpochMillis(process.startTime)
			return {
				id: process.processId,
				instanceId: process.instanceId,
				name: process.instanceName,
				at,
				startedAt: at,
			}
		}),
		...crashes.map((crash) => ({
			id: `crash:${crash.instanceId}`,
			instanceId: crash.instanceId,
			name: crash.instanceName,
			at: DateTime.toEpochMillis(crash.at),
			startedAt: null,
		})),
	].sort((a, b) => b.at - a.at)
	const index = keys.findIndex((key) => key.id === chosen)
	if (index > 0) keys.unshift(...keys.splice(index, 1))
	return keys
}

/** Whole hours and minutes from `start` to `now`. */
export const playtime = (start: number, now: number) => {
	const minutes = Math.max(0, Math.floor((now - start) / 60_000))
	return { hours: Math.floor(minutes / 60), minutes: minutes % 60 }
}
