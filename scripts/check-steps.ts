// How `check:changed` runs its steps and reports them. A step that fails, or throws, fails the run.

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'

export type StepResult = {
	readonly name: string
	readonly ok: boolean
	readonly reused: boolean
}

/** Runs every step at once. A step that fails or dies is a failed step, and the others still report. */
export const runAll = <Step extends { readonly name: string }, E, R>(
	steps: ReadonlyArray<Step>,
	runStep: (step: Step) => Effect.Effect<StepResult, E, R>,
) =>
	Effect.forEach(
		steps,
		(step) =>
			Effect.catchCause(runStep(step), (cause) =>
				Effect.sync(() => {
					console.log(`\n[check] ${step.name}\n${Cause.pretty(cause)}`)
					return { name: step.name, ok: false, reused: false }
				}),
			),
		{ concurrency: 'unbounded' },
	)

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
