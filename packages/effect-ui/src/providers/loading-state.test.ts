import { Effect, Fiber } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { TestClock } from 'effect/testing'
import { expect, test } from 'vite-plus/test'

import {
	beginManualLoading,
	isLoadingPending,
	loadingBarActive,
	loadingStateAtom,
} from './loading-state.ts'

test('beginManualLoading holds a load token until the duration elapses', () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const registry = yield* AtomRegistry.AtomRegistry
			expect(isLoadingPending(registry.get(loadingStateAtom))).toBe(false)

			const fiber = yield* beginManualLoading(500).pipe(
				Effect.forkChild({ startImmediately: true }),
			)
			expect(isLoadingPending(registry.get(loadingStateAtom))).toBe(true)
			expect(loadingBarActive(registry.get(loadingStateAtom))).toBe(true)

			yield* TestClock.adjust('500 millis')
			yield* Fiber.join(fiber)
			expect(isLoadingPending(registry.get(loadingStateAtom))).toBe(false)
		}).pipe(Effect.provide([AtomRegistry.layer, TestClock.layer()])),
	))
