import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Stream from 'effect/Stream'
import { TestClock } from 'effect/testing'
import { it } from '@effect/vitest'
import { expect } from 'vite-plus/test'

import {
	applyBulkOperationEvent,
	bulkOperationStream,
	initialBulkOperationState,
} from './bulk-operations.ts'

it.effect('emits Started, Progressed per item with delay between items, and Finished', () =>
	Effect.gen(function* () {
		const seen: string[] = []
		const fiber = yield* Stream.runCollect(
			bulkOperationStream(
				'update',
				['a', 'b', 'c'],
				(item) => Effect.sync(() => void seen.push(item)),
				{ delayMs: 250 },
			),
		).pipe(Effect.forkChild)

		yield* TestClock.adjust('250 millis')
		yield* TestClock.adjust('250 millis')
		const events = yield* Fiber.join(fiber)

		expect(seen).toEqual(['a', 'b', 'c'])
		expect(events.map((event) => event._tag)).toEqual([
			'Started',
			'Progressed',
			'Progressed',
			'Progressed',
			'Finished',
		])

		const states = events.reduce(
			(acc, event) => [...acc, applyBulkOperationEvent(acc.at(-1)!, event)],
			[initialBulkOperationState],
		)
		expect(states[1]).toEqual({
			isBulkOperating: true,
			bulkOperation: 'update',
			bulkTotal: 3,
			bulkProgress: 0,
		})
		expect(states[4]?.bulkProgress).toBe(3)
		expect(states.at(-1)).toEqual(initialBulkOperationState)
	}),
)
