import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription } from 'effect/ui'

// The model usually needs 200 to 400ms. Showing the indicator inside that window held the finished
// model back for the indicator's minimum time, so it only appears for loads that are really slow.
const LOADING_INDICATOR_DELAY_MS = 600
const LOADING_INDICATOR_MIN_MS = 250

/** Whether the skin preview's loading indicator shows, and since when (`Clock` millis). */
export const SkinPreviewLoading = Schema.Struct({
	showing: Schema.Boolean,
	shownAt: Schema.Number,
})
export type SkinPreviewLoading = typeof SkinPreviewLoading.Type

export const initialSkinPreviewLoading: SkinPreviewLoading = { showing: false, shownAt: 0 }

export const isPreviewVisible = (ready: boolean, loading: SkinPreviewLoading) =>
	ready && !loading.showing

/**
 * The indicator's timers, for a component's `subscriptions`: `shown` once a load has run past
 * the delay, and `hidden` once it is ready and the indicator has shown for its minimum. The
 * caller's update applies them with `{ showing: true, shownAt: at }` and `{ showing: false }`.
 */
export const skinPreviewLoadingSubscriptions = <M>(
	ready: boolean,
	loading: SkinPreviewLoading,
	messages: { readonly shown: (at: number) => M; readonly hidden: M },
) => [
	!ready &&
		!loading.showing &&
		Subscription.make(
			'skin-preview-loading-delay',
			Stream.fromEffect(
				Effect.sleep(LOADING_INDICATOR_DELAY_MS).pipe(
					Effect.andThen(Clock.currentTimeMillis),
					Effect.map(messages.shown),
				),
			),
		),
	ready &&
		loading.showing &&
		Subscription.make('skin-preview-loading-min', loading.shownAt, (shownAt) =>
			Stream.fromEffect(
				Effect.gen(function* () {
					const visibleFor = (yield* Clock.currentTimeMillis) - shownAt
					const remaining = LOADING_INDICATOR_MIN_MS - visibleFor
					if (remaining > 0) yield* Effect.sleep(remaining)
					return messages.hidden
				}),
			),
		),
]
