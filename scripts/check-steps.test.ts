import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { it } from '@effect/vitest'
import { afterEach, describe, expect, vi } from 'vite-plus/test'

import { heavyStepsAtOnce, runAll, summarize } from './check-steps.ts'

const pass = (name: string) => ({ name, ok: true, reused: false, seconds: 1 })
const fail = (name: string) => ({ name, ok: false, reused: false, seconds: 1 })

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
				() => 1,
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
			const twoRun = yield* Deferred.make<void>()
			const lightDone = yield* Deferred.make<void>()
			const results = yield* runAll(
				[...heavy, { name: 'lint' }],
				(step) =>
					Effect.gen(function* () {
						if (step.name === 'lint') {
							yield* Deferred.await(twoRun)
							yield* Deferred.succeed(lightDone, undefined)
							return pass(step.name)
						}
						most = Math.max(most, ++running)
						if (running === 2) yield* Deferred.succeed(twoRun, undefined)
						// Ends only if the light step runs beside the heavy ones.
						yield* Deferred.await(lightDone)
						running--
						return step.name === 'typecheck a' ? fail(step.name) : pass(step.name)
					}),
				() => 2 - running,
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
	it.effect('starts one with no memory free, and never more than four', () =>
		Effect.gen(function* () {
			for (const [freeGb, expected] of [
				[0, 1],
				[6, 2],
				[64, 4],
			] as const) {
				let running = 0
				let most = 0
				const steps = Array.from({ length: 6 }, (_, index) => ({ name: `${index}`, heavy: true }))
				yield* runAll(
					steps,
					(step) =>
						Effect.gen(function* () {
							most = Math.max(most, ++running)
							yield* Effect.yieldNow
							running--
							return pass(step.name)
						}),
					() => heavyStepsAtOnce(freeGb * 2 ** 30) - running,
				)
				expect(most).toBe(expected)
			}
		}),
	)
	it.effect('starts more once memory frees up', () =>
		Effect.gen(function* () {
			let running = 0
			let done = 0
			const most: number[] = []
			yield* runAll(
				Array.from({ length: 5 }, (_, index) => ({ name: `${index}`, heavy: true })),
				(step) =>
					Effect.gen(function* () {
						most.push(++running)
						yield* Effect.yieldNow
						running--
						done++
						return pass(step.name)
					}),
				() => (done === 0 ? 1 : 4) - running,
			)
			expect(most).toEqual([1, 1, 2, 3, 4])
		}),
	)
})
