// How `check:changed` runs its steps and reports them. A step that fails, or throws, fails the run.

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Semaphore from 'effect/Semaphore'

export type StepResult = {
	readonly name: string
	readonly ok: boolean
	readonly reused: boolean
}

/**
 * Runs the light steps at once and `heavyAtOnce` of the heavy ones. A step that fails or dies is a
 * failed step, and the others still report. Results keep the steps' order.
 */
export const runAll = Effect.fn('check.runAll')(function* <
	Step extends { readonly name: string; readonly heavy?: boolean },
	E,
	R,
>(
	steps: ReadonlyArray<Step>,
	runStep: (step: Step) => Effect.Effect<StepResult, E, R>,
	heavyAtOnce: number,
) {
	const heavy = yield* Semaphore.make(heavyAtOnce)
	return yield* Effect.forEach(
		steps,
		(step) => {
			const result = Effect.catchCause(runStep(step), (cause) =>
				Effect.sync(() => {
					console.log(`\n[check] ${step.name}\n${Cause.pretty(cause)}`)
					return { name: step.name, ok: false, reused: false }
				}),
			)
			return step.heavy ? heavy.withPermit(result) : result
		},
		{ concurrency: 'unbounded' },
	)
})

/** How many heavy steps fit in the free memory. A typecheck or a Cargo run takes 2 to 3 GB. */
export function heavyStepsAtOnce(freeBytes: number): number {
	return Math.max(1, Math.min(4, Math.floor(freeBytes / (2.5 * 2 ** 30))))
}

/**
 * The report's lines and the run's exit code. The last line names every failed step, because a
 * failed step's own output can end on a passing test run.
 */
export function summarize(
	results: ReadonlyArray<StepResult>,
	failed: ReadonlyArray<string>,
	skipped: ReadonlyArray<string>,
): { readonly lines: ReadonlyArray<string>; readonly exitCode: 0 | 1 } {
	const lines = ['', '[check] summary']
	for (const { name, ok, reused } of results) {
		lines.push(`  ${ok ? 'pass' : 'FAIL'}  ${name}${reused ? ' (unchanged)' : ''}`)
	}
	for (const name of failed) lines.push(`  FAIL  ${name}`)
	for (const name of skipped) lines.push(`  skip  ${name}`)
	const failures = [
		...results.filter((result) => !result.ok).map((result) => result.name),
		...failed,
	]
	if (failures.length === 0) return { lines, exitCode: 0 }
	lines.push('', `[check] FAILED: ${failures.join(', ')}`)
	return { lines, exitCode: 1 }
}
