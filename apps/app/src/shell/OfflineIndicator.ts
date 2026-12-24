import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import UnplugIcon from '@modrinth/assets/icons/unplug.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	offline: { id: 'app.action-bar.offline', defaultMessage: 'Offline' },
})

const Message = UiSchema.TaggedEnum({ Changed: { offline: Schema.Boolean } })

/** Says "Offline" in the title bar while this computer has no network. */
export const OfflineIndicator = Html.component({
	name: 'OfflineIndicator',
	model: Schema.Struct({ offline: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ offline: false }),
	update: { Changed: ($, { offline }) => $.evolve({ offline }) },
	subscriptions: () => [
		Subscription.make('network', null, () =>
			Stream.merge(
				Stream.fromEventListener(window, 'online'),
				Stream.fromEventListener(window, 'offline'),
			).pipe(
				Stream.map(() => !navigator.onLine),
				Stream.prepend([!navigator.onLine]),
				Stream.map((offline) => Message.Changed({ offline })),
			),
		),
	],
	view: (h, { offline }) =>
		h.div
			.class('contents')
			.children(
				offline &&
					h.div
						.class('flex items-center gap-1')
						.children(
							UnplugIcon(h).class('text-secondary').attr('aria-hidden', 'true'),
							h.span
								.class('text-sm text-contrast')
								.children(h.reads.intl.formatMessage(messages.offline)),
						),
			),
})
