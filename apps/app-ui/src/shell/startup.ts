import { Desktop } from '@amberite/client-runtime/desktop'
import { Startup as StartupState } from '@amberite/contracts/desktop'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { Transition } from '@amberite/effect-ui/transition'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Splash } from './splash.ts'
import { WindowControls } from './window-controls.ts'

const Message = UiSchema.TaggedEnum({
	ChangedStartup: { startup: StartupState },
	ClickedRetry: {},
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
	model: Schema.Struct({ startup: StartupState }),
	message: Message,
	reads: { intl: I18n },
	slots: ['default'],
})
	.make({
		init: () => ({ startup: { _tag: 'Starting' } }),
		update: {
			ChangedStartup: ($, { startup }) => $.evolve({ startup }),
			ClickedRetry: ($) => $.run(RetryStartup.make()),
		},
		subscriptions: () => [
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
		view: (h, { startup }) =>
			h.div.class('contents').children(
				startup._tag === 'Ready' && h.slots.default,
				Transition(h, {
					props: { name: 'splash-fade' },
					view: (transition) =>
						transition.el(
							startup._tag !== 'Ready' &&
								Splash(h, { intl: h.reads.intl, startup, onRetry: Message.ClickedRetry() }),
						),
				}),
				// The splash covers the page's window controls.
				startup._tag !== 'Ready' && h.props.windowControls && WindowControls(h, {}),
			),
	})
	.pipe(Component.provide(RetryStartup.layer))
