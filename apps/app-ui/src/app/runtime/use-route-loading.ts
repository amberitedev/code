import { LoadingBar } from '@amberite/effect-ui/components/base/LoadingBar'
import {
	holdLoading,
	LoadingState,
	loadingBarActive,
} from '@amberite/effect-ui/providers/loading-state'
import { Effect, Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, Router, UiAtom, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute, ROUTE_META } from '../../routes.ts'
import { ScrollEntry, ViewportScrollRestore } from './use-viewport-scroll-restore.ts'

/** Whether the title bar's back and forward buttons have somewhere to go. */
export const HistoryNavigation = UiAtom.share(
	Atom.make({ canNavigateBack: false, canNavigateForward: false }).pipe(Atom.keepAlive),
	{ name: 'HistoryNavigation' },
)

const entryOf = (
	route: typeof AppRoute.Type,
	{ seq, url, hash, action }: Router.Location,
): ScrollEntry => ({
	seq,
	path: AppRoute.printPath(route),
	fullPath: url + hash,
	pop: action === 'pop',
	saveScroll: ROUTE_META[route._tag]?.saveScroll ?? false,
	manualScroll: ROUTE_META[route._tag]?.manualScroll ?? false,
})

const Message = UiSchema.TaggedEnum({
	Navigated: { route: AppRoute, entry: ScrollEntry, index: Schema.Number },
	SettledNavigation: { seq: Schema.Number },
	FinishedLoading: {},
})

// vue-router's `afterEach` ran once the page could render; the bar holds on 100ms past it.
const SettleNavigation = Command.make(
	'SettleNavigation',
	{ args: { seq: Schema.Number } },
	({ seq }) => Effect.sleep('100 millis').pipe(Effect.as(Message.SettledNavigation({ seq }))),
)

/** App.vue's scope id, for the container's rules in `app.css`. */
const scoped = 'data-v-a166a1aa'

/**
 * The App's route loading: the bar at the top of the page while a navigation settles, the
 * viewport's scroll on navigation, and where history can go. App.vue's `loading-indicator-container`,
 * rendered where it was, at the start of `.app-viewport`. Takes the App's route when it mounts and
 * follows the Router from there.
 */
export const RouteLoading = Html.component({
	name: 'RouteLoading',
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({
		route: AppRoute,
		entry: ScrollEntry,
		// The latest navigation holds the bar until it settles.
		navigating: Schema.Boolean,
		// The furthest history entry a push reached, which forward can return to.
		furthest: Schema.Number,
	}),
	message: Message,
	reads: {
		loading: {
			owner: LoadingState,
			// PORT: components/ui/SplashScreen.vue turned the bar on once its fade ended, after the first
			// loads. Until it lands the bar comes on as they end.
			onChange: (state) =>
				state.tokens.length === 0 && !state.barEnabled ? Message.FinishedLoading() : undefined,
		},
	},
}).make({
	init: ($) =>
		$.set({
			route: $.props.route,
			entry: {
				seq: 0,
				path: AppRoute.printPath($.props.route),
				fullPath: AppRoute.print($.props.route),
				pop: false,
				saveScroll: false,
				manualScroll: false,
			},
			navigating: true,
			furthest: 0,
		}).run(SettleNavigation.make({ seq: 0 })),
	update: {
		Navigated: ($, { route, entry, index }) => {
			// Following a link to the current page settles at once, as vue-router's duplicate did.
			if (entry.seq === $.model.entry.seq) return $.model
			// PORT: helpers/analytics.ts `trackEvent('PageView', { path, fromPath, failed: false })`, with
			// the routes' patterns (`/hosting/manage/:id`), never the address.
			const furthest = entry.pop ? Math.max($.model.furthest, index) : index
			return $.set({ route, entry, navigating: true, furthest }).run(
				SettleNavigation.make({ seq: entry.seq }),
				HistoryNavigation.set({
					canNavigateBack: index > 0,
					canNavigateForward: index < furthest,
				}),
			)
		},
		// PORT: App.vue's `stateInitialized`, which also had to be true for the bar to stop.
		SettledNavigation: ($, { seq }) =>
			seq === $.model.entry.seq ? $.evolve({ navigating: false }) : $.model,
		FinishedLoading: ($) => $.run(LoadingState.set({ _tag: 'Enabled', enabled: true })),
	},
	subscriptions: ({ model }) => [
		Router.subscription(AppRoute, model.route, (route, location) =>
			Message.Navigated({ route, entry: entryOf(route, location), index: location.index }),
		),
		model.navigating && holdLoading('RouteNavigation'),
	],
	view: (h, model) =>
		h.div
			.attr(scoped, '')
			.class('loading-indicator-container h-8 fixed z-50 pointer-events-none')
			.style({
				top: 'calc(var(--top-bar-height))',
				left: 'calc(var(--left-bar-width))',
				width: 'calc(100% - var(--left-bar-width) - var(--right-bar-width))',
			})
			.onMount(ViewportScrollRestore(model.entry))
			.children(
				LoadingBar(h, {
					active: loadingBarActive(h.reads.loading),
					position: 'absolute',
					throttle: 300,
				}),
			),
})
