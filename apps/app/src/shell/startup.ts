import { Desktop } from '@amberite/client-runtime/desktop'
import { Startup as StartupState } from '@amberite/contracts/desktop'
import { I18n } from '@amberite/ui/providers/i18n'
import { Transition } from '@amberite/ui/transition'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Splash } from './splash.ts'
import { WindowControls } from './window-controls.ts'

const Message = UiSchema.TaggedEnum({
	ChangedStartup: { startup: StartupState },
	ShownLongEnough: {},
	ClickedRetry: {},
	ClickedCancelMove: {},
})

/**
 * Asks the desktop host to start the engine again; the startup stream shows how it goes. A call
 * that cannot reach the host ends that stream too, which then shows why.
 */
export class RetryStartup extends Command.Service<RetryStartup>()('shell/RetryStartup', {}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop
					.RetryStartup()
					.pipe(Effect.catch((error) => Effect.logWarning('Could not retry the start', error))),
		),
	)
}

/** Calls off a failed move of the data folder, then starts the App again on the old one. */
export class CancelDirectoryChange extends Command.Service<CancelDirectoryChange>()(
	'shell/CancelDirectoryChange',
	{},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.CancelDirectoryChange().pipe(
					Effect.andThen(desktop.RetryStartup()),
					Effect.catch((error) =>
						Effect.logWarning('Could not cancel the directory change', error),
					),
				),
		),
	)
}

/**
 * Follows the desktop host's start: the `Splash` while it starts or after it failed, then the
 * default slot, which the old App did not draw until it had started.
 */
export const Startup = Html.component({
	name: 'Startup',
	props: Schema.Struct({
		/** The window has no native title bar, so the splash draws its controls. */
		windowControls: Schema.Boolean,
	}),
	model: Schema.Struct({
		startup: StartupState,
		/** The splash stays half a second at least, over a page that is up already. */
		shownLongEnough: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	slots: ['default'],
})
	.make({
		init: () => ({ startup: { _tag: 'Starting' }, shownLongEnough: false }),
		update: {
			ChangedStartup: ($, { startup }) => $.evolve({ startup }),
			ShownLongEnough: ($) => $.evolve({ shownLongEnough: true }),
			ClickedRetry: ($) => $.run(RetryStartup.make()),
			ClickedCancelMove: ($) => $.run(CancelDirectoryChange.make()),
		},
		subscriptions: ({ model }) => [
			!model.shownLongEnough &&
				Subscription.make('shown', null, () =>
					Stream.fromEffect(Effect.as(Effect.sleep('500 millis'), Message.ShownLongEnough())),
				),
			Subscription.make('startup', null, () =>
				Stream.unwrap(Effect.map(Desktop, (desktop) => desktop.WatchStartup())).pipe(
					Stream.catch((error) =>
						Stream.succeed<StartupState>({
							_tag: 'Failed',
							reason: { _tag: 'Unknown', detail: error.message },
						}),
					),
					Stream.map((startup) => Message.ChangedStartup({ startup })),
				),
			),
		],
		view: (h, { startup, shownLongEnough }) => {
			const splash =
				startup._tag !== 'Ready'
					? startup
					: shownLongEnough
						? null
						: ({ _tag: 'Starting' } as const)
			return h.div.class('contents').children(
				startup._tag === 'Ready' && h.slots.default,
				Transition(h, {
					props: { name: 'splash-fade' },
					view: (transition) =>
						transition.el(
							splash !== null &&
								Splash(h, {
									intl: h.reads.intl,
									startup: splash,
									onRetry: Message.ClickedRetry(),
									onCancelMove: Message.ClickedCancelMove(),
								}),
						),
				}),
				// The splash covers the page's window controls.
				splash !== null && h.props.windowControls && WindowControls(h, {}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(RetryStartup.layer, CancelDirectoryChange.layer)))
