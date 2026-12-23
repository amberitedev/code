import { Engine } from '@amberite/client-runtime/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	warning: { id: 'app.notification.warning', defaultMessage: 'Warning' },
})

const Message = UiSchema.TaggedEnum({ Warned: { message: Schema.String } })

/** Shows each warning the engine raises, such as a skin Mojang refused, as a notification. */
export const Warnings = Html.component({
	name: 'Warnings',
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		Warned: ($, { message }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.warning),
						text: message,
						type: 'warning',
					},
				}),
			),
	},
	subscriptions: () => [
		Subscription.make('warnings', null, () =>
			Stream.unwrap(Effect.map(Engine, (engine) => engine.WatchWarnings())).pipe(
				Stream.map(({ message }) => Message.Warned({ message })),
				Stream.catchCause((cause) =>
					Stream.fromEffect(Effect.logWarning('Stopped following warnings', cause)).pipe(
						Stream.drain,
					),
				),
			),
		),
	],
	view: (h) => h.div.class('hidden'),
})
