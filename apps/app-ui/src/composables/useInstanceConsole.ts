import { logs } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'

// PORT: packages/ui/src/composables/server-console.ts `createConsoleState`. This is the part of
// its state the live console uses.
interface ConsoleState {
	readonly output: { readonly value: ReadonlyArray<unknown> }
	readonly addLegacyLog: (text: string) => void
	readonly clear: () => void
}
const createConsoleState = (): ConsoleState => ({
	output: { value: [] },
	addLegacyLog: () => {},
	clear: () => {},
})

/** Each instance's live console, kept while the App runs so reopening the tab shows it at once. */
const consoles = new Map<string, ConsoleState>()

function liveConsoleOf(instanceId: string): ConsoleState {
	let live = consoles.get(instanceId)
	if (!live) consoles.set(instanceId, (live = createConsoleState()))
	return live
}

// PORT: helpers/logs.js (A1) `get_live_log_buffer` and `clear_log_buffer` make these calls.
const clearLogBuffer = (instanceId: string) =>
	Local.use((local) => local.call(logs.ClearLiveLog, { params: { id: instanceId } })).pipe(
		Effect.ignore,
	)

/** An instance's live console: what its running game printed, filled from the App's buffer. */
export function useInstanceConsole(instanceId: string) {
	const liveConsole = liveConsoleOf(instanceId)
	return {
		liveConsole,
		/** Fills an empty live console with the run's buffered output. */
		hydrate: Effect.suspend(() =>
			liveConsole.output.value.length > 0
				? Effect.void
				: Local.use((local) => local.call(logs.GetLiveLog, { params: { id: instanceId } })).pipe(
						Effect.map((buffer) => {
							if (buffer) liveConsole.addLegacyLog(buffer)
						}),
					),
		),
		clearLive: Effect.suspend(() => {
			liveConsole.clear()
			return clearLogBuffer(instanceId)
		}),
		destroy: Effect.suspend(() => {
			consoles.delete(instanceId)
			return clearLogBuffer(instanceId)
		}),
	}
}
