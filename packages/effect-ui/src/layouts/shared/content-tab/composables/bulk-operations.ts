import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'

export const BulkOperationType = Schema.Literals(['enable', 'disable', 'delete', 'update'])
export type BulkOperationType = typeof BulkOperationType.Type

export const BulkOperationState = Schema.Struct({
	isBulkOperating: Schema.Boolean,
	bulkProgress: Schema.Number,
	bulkTotal: Schema.Number,
	bulkOperation: Schema.NullOr(BulkOperationType),
})
export type BulkOperationState = typeof BulkOperationState.Type

export const initialBulkOperationState: BulkOperationState = {
	isBulkOperating: false,
	bulkProgress: 0,
	bulkTotal: 0,
	bulkOperation: null,
}

export const BulkOperationEvent = UiSchema.TaggedEnum({
	Started: { operation: BulkOperationType, total: Schema.Number },
	Progressed: { progress: Schema.Number },
	Finished: {},
})
export type BulkOperationEvent = typeof BulkOperationEvent.Type

export const applyBulkOperationEvent = (
	state: BulkOperationState,
	event: BulkOperationEvent,
): BulkOperationState =>
	BulkOperationEvent.match(event, {
		Started: ({ operation, total }) => ({
			isBulkOperating: true,
			bulkOperation: operation,
			bulkTotal: total,
			bulkProgress: 0,
		}),
		Progressed: ({ progress }) => ({
			...state,
			bulkProgress: progress,
		}),
		Finished: () => initialBulkOperationState,
	})

export const BULK_OPERATION_LEAVE_CONFIRMATION =
	'A bulk operation is in progress. Are you sure you want to leave?'

/**
 * Runs `fn` sequentially over `items` with `delayMs` (default 250) between items, emitting
 * `Started`, `Progressed` after each item, and `Finished` even on failure or interruption.
 */
export const bulkOperationStream = <T, E, R>(
	operation: BulkOperationType,
	items: ReadonlyArray<T>,
	fn: (item: T) => Effect.Effect<void, E, R>,
	options?: { readonly delayMs?: number },
): Stream.Stream<BulkOperationEvent, E, R> => {
	const delayMs = options?.delayMs ?? 250
	return Stream.callback<BulkOperationEvent, E, R>((queue) =>
		Effect.gen(function* () {
			yield* Queue.offer(queue, BulkOperationEvent.Started({ operation, total: items.length }))
			for (let index = 0; index < items.length; index++) {
				const item = items[index]
				if (item === undefined) continue
				yield* fn(item)
				const progress = index + 1
				yield* Queue.offer(queue, BulkOperationEvent.Progressed({ progress }))
				if (delayMs > 0 && progress < items.length) {
					yield* Effect.sleep(Duration.millis(delayMs))
				}
			}
		}).pipe(
			Effect.ensuring(Queue.offer(queue, BulkOperationEvent.Finished())),
			Effect.onExit((exit) =>
				exit._tag === 'Failure' ? Queue.failCause(queue, exit.cause) : Queue.end(queue),
			),
		),
	)
}

/** Guards window unload while a bulk operation is running, paired with `Router.blocked`. */
export const bulkOperationBeforeUnload = (operating: boolean) =>
	operating
		? Subscription.make(
				'bulk-operation-beforeunload',
				Stream.callback<never>(() => {
					if (typeof window === 'undefined') return Effect.void
					const handleBeforeUnload = (e: BeforeUnloadEvent) => {
						e.preventDefault()
						return ''
					}
					window.addEventListener('beforeunload', handleBeforeUnload)
					return Effect.sync(() => window.removeEventListener('beforeunload', handleBeforeUnload))
				}),
			)
		: false
