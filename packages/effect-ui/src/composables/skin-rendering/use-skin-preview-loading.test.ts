import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'
import { TestClock } from 'effect/testing'
import { expect, it } from 'vite-plus/test'

import {
	initialSkinPreviewLoading,
	type SkinPreviewLoading,
	skinPreviewLoadingSubscriptions,
} from './use-skin-preview-loading.ts'

const messages = { shown: (at: number) => `shown at ${at}`, hidden: 'hidden' }

const timers = (ready: boolean, loading: SkinPreviewLoading) =>
	skinPreviewLoadingSubscriptions(ready, loading, messages).flatMap((timer) =>
		timer === false ? [] : [timer],
	)

/** Starts the one timer `now` ms in, and reads what it sent `after` ms later, if anything. */
const sentAfter = (ready: boolean, loading: SkinPreviewLoading, now: number, after: number) =>
	Effect.gen(function* () {
		yield* TestClock.setTime(now)
		const [timer] = timers(ready, loading)
		if (timer === undefined) throw new Error('no timer runs')
		const fiber = yield* Effect.forkChild(Stream.runHead(timer.stream))
		yield* TestClock.adjust(after)
		const exit = fiber.pollUnsafe()
		yield* Fiber.interrupt(fiber)
		return exit?._tag === 'Success' ? Option.getOrUndefined(exit.value) : undefined
	}).pipe(Effect.provide(TestClock.layer()), Effect.runPromise)

it('a load past 600ms shows the indicator, with the time it showed', async () => {
	expect(await sentAfter(false, initialSkinPreviewLoading, 1000, 599)).toBeUndefined()
	expect(await sentAfter(false, initialSkinPreviewLoading, 1000, 600)).toBe('shown at 1600')
})

it('once ready, a shown indicator stays for 250ms in all', async () => {
	const loading = { showing: true, shownAt: 1000 }
	expect(await sentAfter(true, loading, 1100, 149)).toBeUndefined()
	expect(await sentAfter(true, loading, 1100, 150)).toBe('hidden')
	expect(await sentAfter(true, loading, 2000, 0)).toBe('hidden')
})

it('no timer runs while ready and hidden, or while loading and shown', () => {
	expect(timers(true, initialSkinPreviewLoading)).toHaveLength(0)
	expect(timers(false, { showing: true, shownAt: 0 })).toHaveLength(0)
})
