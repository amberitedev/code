import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { TestClock } from 'effect/testing'
import { expect, test } from 'vite-plus/test'

import { Tooltips } from './tooltip.ts'

// The service only keys on elements and reads their sources, so a bare object stands in for one.
const element = (text: string) =>
	Effect.gen(function* () {
		const el = {} as HTMLElement
		yield* (yield* Tooltips).bind(el, { placement: 'top', getText: () => text })
		return el
	})

const shownText = Effect.flatMap(Tooltips, ({ active }) =>
	Effect.map(SubscriptionRef.get(active), (state) => state.text),
)

const run = (body: Effect.Effect<void, never, Tooltips>) =>
	Effect.gen(function* () {
		// Far from 0, which reads as a tooltip that just closed.
		yield* TestClock.setTime(60_000)
		yield* body
	}).pipe(
		Effect.scoped,
		Effect.provide(Layer.provideMerge(Tooltips.layer, TestClock.layer())),
		Effect.runPromise,
	)

test('a hovered element shows its tooltip after the show delay', () =>
	run(
		Effect.gen(function* () {
			const tooltips = yield* Tooltips
			const el = yield* element('Settings')
			yield* tooltips.enter(el)
			yield* TestClock.adjust(299)
			expect(yield* shownText).toBe(null)
			yield* TestClock.adjust(1)
			expect(yield* shownText).toBe('Settings')
		}),
	))

test('moving to a neighbor while one shows opens it at once, and leaving hides after the hide delay', () =>
	run(
		Effect.gen(function* () {
			const tooltips = yield* Tooltips
			const first = yield* element('Home')
			const second = yield* element('Library')
			yield* tooltips.enter(first)
			yield* TestClock.adjust(300)
			yield* tooltips.leave(first)
			yield* TestClock.adjust(399)
			expect(yield* shownText).toBe('Home')
			yield* tooltips.enter(second)
			expect(yield* shownText).toBe('Library')
			yield* tooltips.leave(second)
			yield* TestClock.adjust(400)
			expect(yield* shownText).toBe(null)
		}),
	))

test('dismiss closes the tooltip and drops one waiting to show', () =>
	run(
		Effect.gen(function* () {
			const tooltips = yield* Tooltips
			const first = yield* element('Home')
			const second = yield* element('Library')
			yield* tooltips.enter(first)
			yield* TestClock.adjust(300)
			yield* tooltips.dismiss
			expect(yield* shownText).toBe(null)
			yield* tooltips.enter(second)
			yield* tooltips.dismiss
			yield* TestClock.adjust(1_000)
			expect(yield* shownText).toBe(null)
		}),
	))
