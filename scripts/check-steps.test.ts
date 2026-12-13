import * as Effect from 'effect/Effect'
import { it } from '@effect/vitest'
import { describe, expect, vi } from 'vite-plus/test'

import { runAll, summarize } from './check-steps.ts'

const pass = (name: string) => ({ name, ok: true, reused: false })
const fail = (name: string) => ({ name, ok: false, reused: false })

describe('summarize', () => {
	it('passes when every step passes', () => {
		expect(summarize([pass('lint'), pass('rust build')], [], []).exitCode).toBe(0)
	})

	it('fails the run, and names the step last, when one fails after passing output', () => {
		const { exitCode, lines } = summarize(
			[pass('lint'), fail('rust build, clippy and tests')],
			[],
			[],
		)
		expect(exitCode).toBe(1)
		expect(lines.at(-1)).toBe('[check] FAILED: rust build, clippy and tests')
	})

	it('fails the run for a check that could not start', () => {
		const { exitCode, lines } = summarize(
			[pass('lint')],
			['rust tests (cargo metadata failed)'],
			[],
		)
		expect(exitCode).toBe(1)
		expect(lines.at(-1)).toContain('rust tests (cargo metadata failed)')
	})
})

describe('runAll', () => {
	it.effect('counts a step that throws as failed, and still reports the others', () =>
		Effect.gen(function* () {
			vi.spyOn(console, 'log').mockImplementation(() => {})
			const results = yield* runAll([{ name: 'a' }, { name: 'b' }], (step) =>
				Effect.sync(() => {
					if (step.name === 'a') throw new Error('could not spawn')
					return pass(step.name)
				}),
			)
			expect(results.map((result) => result.ok)).toEqual([false, true])
			expect(summarize(results, [], []).exitCode).toBe(1)
		}),
	)
})
