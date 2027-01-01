import { Desktop } from '@amberite/client-runtime/desktop'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'

export const appCacheMessages = defineMessages({
	title: {
		id: 'app.settings.resource-management.app-cache.title',
		defaultMessage: 'App cache',
	},
	description: {
		id: 'app.settings.resource-management.app-cache.description',
		defaultMessage:
			'Clear cached data and download it again from Modrinth. The app may load more slowly until the cache is rebuilt.',
	},
	clear: { id: 'app.settings.troubleshooting.clear-cache', defaultMessage: 'Clear cache' },
	confirmTitle: {
		id: 'app.settings.troubleshooting.clear-cache.confirm.title',
		defaultMessage: 'Clear the app cache?',
	},
	confirmDescription: {
		id: 'app.settings.resource-management.app-cache.confirm.description',
		defaultMessage: 'The app may load more slowly until the cache is rebuilt.',
	},
})

class ClearCache extends Command.Service<ClearCache>()('settings/ClearCache', {
	args: {},
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.ClearCache().pipe(Effect.catchCause((cause) => Effect.fail(causeMessage(cause)))),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	Clicked: {},
	Hid: {},
	Confirmed: {},
	Cleared: {},
	Failed: { reason: Schema.String },
})

const clearCache = () =>
	ClearCache.make().pipe(
		Command.match({
			onSuccess: () => Message.Cleared(),
			onFailure: (reason) => Message.Failed({ reason }),
		}),
	)

/** Troubleshooting's way to drop what the App has cached from Modrinth. */
export const AppCache = Html.component({
	name: 'AppCache',
	props: Schema.Struct({ skipConfirm: Schema.Boolean }),
	model: Schema.Struct({ confirming: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
})
	.make({
		init: () => ({ confirming: false }),
		update: {
			Clicked: ($) => ($.props.skipConfirm ? $.run(clearCache()) : $.evolve({ confirming: true })),
			Hid: ($) => $.evolve({ confirming: false }),
			Confirmed: ($) => $.evolve({ confirming: false }).run(clearCache()),
			Cleared: ($) => $.model,
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
							text: reason,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			return h.div.children(
				SettingsRow(h, {
					id: 'app-cache',
					title: t(appCacheMessages.title),
					description: t(appCacheMessages.description),
					control: Button(h, { disabled: h.isRunning(ClearCache) })
						.on('click', Message.Clicked())
						.children(TrashIcon(h).attr('aria-hidden', 'true'), t(appCacheMessages.clear)),
				}),
				ConfirmModal(h, {
					key: 'confirm',
					props: {
						open: model.confirming,
						title: t(appCacheMessages.confirmTitle),
						description: t(appCacheMessages.confirmDescription),
						proceedLabel: t(appCacheMessages.clear),
					},
					onEmit: {
						Proceed: () => Message.Confirmed(),
						Hide: () => Message.Hid(),
						AfterHide: () => undefined,
					},
				}),
			)
		},
	})
	.pipe(Component.provide(ClearCache.layer))
