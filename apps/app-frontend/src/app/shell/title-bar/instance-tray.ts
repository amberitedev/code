import type { ProcessMetadata, ProcessPayload } from '@amberite/contracts/engine'

/** A game that crashed. A crashed process is gone from the process list, so the tray keeps it. */
export interface Crash {
	instanceId: string
	at: number
}

/** One key in the tray: a running game, or a crash (`process` is null) waiting to be dismissed. */
export interface TrayKey {
	id: string
	instanceId: string
	at: number
	process: ProcessMetadata | null
}

/** A crash adds its instance's key, and launching that instance again clears it. */
export function nextCrashes(crashes: Crash[], event: ProcessPayload, at: number): Crash[] {
	if (event.event === 'finished' && !event.crashed) return crashes
	const rest = crashes.filter((crash) => crash.instanceId !== event.instance_id)
	return event.event === 'launched' ? rest : [...rest, { instanceId: event.instance_id, at }]
}

/** Newest first, except the key the user chose leads while it is still there. */
export function trayKeys(
	processes: ProcessMetadata[],
	crashes: Crash[],
	chosen: string | null,
): TrayKey[] {
	const keys: TrayKey[] = [
		...processes.map((process) => ({
			id: process.uuid,
			instanceId: process.instance_id,
			at: Date.parse(process.start_time),
			process,
		})),
		...crashes.map((crash) => ({
			id: `crash:${crash.instanceId}`,
			instanceId: crash.instanceId,
			at: crash.at,
			process: null,
		})),
	].sort((a, b) => b.at - a.at)
	const index = keys.findIndex((key) => key.id === chosen)
	if (index > 0) keys.unshift(...keys.splice(index, 1))
	return keys
}

/** Whole hours and minutes since `startTime`. */
export function playtime(startTime: string, now: number) {
	const minutes = Math.max(0, Math.floor((now - Date.parse(startTime)) / 60_000))
	return { hours: Math.floor(minutes / 60), minutes: minutes % 60 }
}
