// How `check:changed` runs its steps and reports them. A step that fails, or throws, fails the run.

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'

export type StepResult = {
	readonly name: string
	readonly ok: boolean
	readonly reused: boolean
	/** How long it ran. */
	readonly seconds: number
}

/** The most heavy steps to run at once, however much memory is free. */
const HEAVY_AT_MOST = 4

/**
 * Runs the light steps at once, and as many heavy ones as `room` says fit beside what runs already.
 * It asks again each time one ends, because other checkouts take and free memory too. A step that
 * fails or dies is a failed step, and the others still report. Results keep the steps' order.
 */
export const runAll = Effect.fn('check.runAll')(function* <
	Step extends { readonly name: string; readonly heavy?: boolean },
	E,
	R,
>(
	steps: ReadonlyArray<Step>,
	runStep: (step: Step) => Effect.Effect<StepResult, E, R>,
	room: () => number,
) {
	const results = new Map<Step, StepResult>()
	const run = (step: Step) =>
		runStep(step).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					console.log(`\n[check] ${step.name}\n${Cause.pretty(cause)}`)
					return { name: step.name, ok: false, reused: false, seconds: 0 }
				}),
			),
			Effect.map((result) => results.set(step, result)),
		)
	const waiting = steps.filter((step) => step.heavy)
	let running = 0
	const runHeavy: Effect.Effect<void, never, R> = Effect.suspend(() => {
		const fit = Math.min(HEAVY_AT_MOST - running, Math.max(running === 0 ? 1 : 0, room()))
		const next = waiting.splice(0, fit)
		running += next.length
		return Effect.forEach(
			next,
			(step) =>
				run(step).pipe(
					Effect.tap(() => Effect.sync(() => running--)),
					Effect.andThen(runHeavy),
				),
			{ concurrency: 'unbounded', discard: true },
		)
	})
	yield* Effect.all(
		[
			Effect.forEach(
				steps.filter((step) => !step.heavy),
				run,
				{
					concurrency: 'unbounded',
					discard: true,
				},
			),
			runHeavy,
		],
		{ concurrency: 'unbounded', discard: true },
	)
	return steps.map((step) => results.get(step)!)
})

/** How many more heavy steps fit in the free memory. A typecheck or a Cargo run takes 2 to 3 GB. */
export function heavyStepsAtOnce(freeBytes: number): number {
	return Math.floor(freeBytes / (2.5 * 2 ** 30))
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
	for (const { name, ok, reused, seconds } of results) {
		const note = reused ? 'nothing it reads changed' : `${seconds.toFixed(1)}s`
		lines.push(`  ${ok ? 'pass' : 'FAIL'}  ${name} (${note})`)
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
