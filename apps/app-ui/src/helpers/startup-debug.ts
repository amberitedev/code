import { Cause, Effect } from 'effect'

// PORT: packages/ui composables/debug-logger.ts `useDebugLogger('Startup')`, which also names the caller.
const debug = (...args: unknown[]) => console.debug('[Startup]', ...args)

export function debugStartup(event: string, details: Record<string, unknown> = {}): void {
	if (!import.meta.env.DEV) return
	debug(
		event,
		JSON.stringify({
			at: new Date().toISOString(),
			sinceNavigationMs: Math.round(performance.now()),
			...details,
		}),
	)
}

/** Logs a startup step's start, end and a note every 2 seconds it is pending, in a dev build. */
export const traceStartupStep = <A, E, R>(label: string, run: Effect.Effect<A, E, R>) => {
	if (!import.meta.env.DEV) return run
	const elapsedMs = (startedAt: number) => Math.round(performance.now() - startedAt)
	return Effect.suspend(() => {
		const startedAt = performance.now()
		debugStartup('Step started', { label })
		return run.pipe(
			Effect.raceFirst(
				Effect.sleep('2 seconds').pipe(
					Effect.andThen(
						Effect.sync(() =>
							debugStartup('Step still pending', { label, elapsedMs: elapsedMs(startedAt) }),
						),
					),
					Effect.andThen(Effect.never),
				),
			),
			Effect.tap(() =>
				Effect.sync(() =>
					debugStartup('Step completed', { label, elapsedMs: elapsedMs(startedAt) }),
				),
			),
			Effect.tapCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)
					debugStartup('Step failed', {
						label,
						elapsedMs: elapsedMs(startedAt),
						errorType: error instanceof Error ? error.name : typeof error,
					})
				}),
			),
		)
	})
}
