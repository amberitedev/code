import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { it } from '@effect/vitest'
import { afterEach, describe, expect, vi } from 'vite-plus/test'

import { heavyStepsAtOnce, runAll, summarize } from './check-steps.ts'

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
	afterEach(() => vi.restoreAllMocks())

	it.effect('counts a step that throws as failed, and still reports the others', () =>
		Effect.gen(function* () {
			vi.spyOn(console, 'log').mockImplementation(() => {})
			const results = yield* runAll(
				[{ name: 'a' }, { name: 'b' }],
				(step) =>
					Effect.sync(() => {
						if (step.name === 'a') throw new Error('could not spawn')
						return pass(step.name)
					}),
				1,
			)
			expect(results.map((result) => result.ok)).toEqual([false, true])
			expect(summarize(results, [], []).exitCode).toBe(1)
		}),
	)

	it.effect('holds back heavy steps only, and keeps going after one that fails', () =>
		Effect.gen(function* () {
			const heavy = ['typecheck a', 'typecheck b', 'typecheck c'].map((name) => ({
				name,
				heavy: true,
			}))
			let running = 0
			let most = 0
			const lightDone = yield* Deferred.make<void>()
			const results = yield* runAll(
				[...heavy, { name: 'lint' }],
				(step) =>
					Effect.gen(function* () {
						if (step.name === 'lint') {
							yield* Deferred.succeed(lightDone, undefined)
							return pass(step.name)
						}
						most = Math.max(most, ++running)
						// Ends only if the light step runs beside the heavy ones.
						yield* Deferred.await(lightDone)
						running--
						return step.name === 'typecheck a' ? fail(step.name) : pass(step.name)
					}),
				2,
			)
			expect(most).toBe(2)
			expect(results.map((result) => result.name)).toEqual([
				...heavy.map((step) => step.name),
				'lint',
			])
			expect(results.map((result) => result.ok)).toEqual([false, true, true, true])
		}),
	)
})

describe('heavyStepsAtOnce', () => {
	it('always runs one, and never more than four', () => {
		const gb = 2 ** 30
		expect([0, 3, 6, 64].map((free) => heavyStepsAtOnce(free * gb))).toEqual([1, 1, 2, 4])
	})
})
