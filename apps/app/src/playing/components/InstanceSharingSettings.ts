import { ShareInviteLinks } from '@amberite/client-runtime/queries/sharing'
import { Instance } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { offlineChanges } from '../../shell/offline.ts'
import { ShareAction } from '../../sharing/components/ShareAction.ts'
import { SharingSettings } from '../../sharing/components/SharingSettings.ts'
import { ShareFailed, shareFailedNotification } from '../../sharing/share-errors.ts'

const messages = defineMessages({
	unpublishDescription: {
		id: 'app.instance.settings.sharing.unpublish-description',
		defaultMessage:
			'Remove this shared instance from Amberite and stop sending updates to anyone using it. Your local instance will not be affected.',
	},
	unpublishConfirmation: {
		id: 'app.instance.settings.sharing.unpublish-confirmation',
		defaultMessage:
			"This deletes the shared instance from Amberite's servers. People using it in the Amberite App will stop receiving updates, but your local instance and its content will stay on this device.",
	},
})

const Message = UiSchema.TaggedEnum({
	ChangedOffline: { offline: Schema.Boolean },
	ClickedRetry: {},
	ConfirmedRevoke: { inviteId: Schema.String },
	ConfirmedUnpublish: {},
	Done: {},
	Failed: { error: ShareFailed },
})

const done = Command.match({
	onSuccess: () => Message.Done(),
	onFailure: (error: ShareFailed) => Message.Failed({ error }),
})

class RetryInviteLinks extends Command.Service<RetryInviteLinks>()('playing/RetryInviteLinks', {
	args: { instanceId: Schema.String },
	invalidates: (args) => [ShareInviteLinks.entry(args)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** The Sharing page of the settings of an instance its user shares. */
export const InstanceSharingSettings = Html.component({
	name: 'InstanceSharingSettings',
	props: Schema.Struct({ instance: Instance }),
	model: Schema.Struct({ offline: Schema.Boolean, unpublishing: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		links: { query: ShareInviteLinks, args: ({ props }) => ({ instanceId: props.instance.id }) },
	},
})
	.make({
		init: () => ({ offline: false, unpublishing: false }),
		subscriptions: () => [
			Subscription.make('network', null, () =>
				offlineChanges((offline) => Message.ChangedOffline({ offline })),
			),
		],
		update: {
			ChangedOffline: ($, { offline }) => $.evolve({ offline }),
			ClickedRetry: ($) => $.run(RetryInviteLinks.make({ instanceId: $.props.instance.id })),
			ConfirmedRevoke: ($, { inviteId }) =>
				$.run(
					ShareAction.make({
						instanceId: $.props.instance.id,
						change: { _tag: 'RevokeLink', inviteId },
					}).pipe(done),
				),
			ConfirmedUnpublish: ($) =>
				$.evolve({ unpublishing: true }).run(
					ShareAction.make({
						instanceId: $.props.instance.id,
						change: { _tag: 'Unpublish' },
					}).pipe(done),
				),
			Done: ($) => $.evolve({ unpublishing: false }),
			Failed: ($, { error }) =>
				$.evolve({ unpublishing: false }).send(
					Notifications,
					shareFailedNotification($.reads.intl, error, true),
				),
		},
		view: (h, { offline, unpublishing }) => {
			const t = h.reads.intl.formatMessage
			const { links } = h.queries
			return SharingSettings(h, {
				key: 'sharing',
				props: {
					links: AsyncResult.isSuccess(links)
						? links.value.map(({ id, uses, maxUses, expiration }) => ({
								id,
								uses,
								maxUses,
								expiration: DateTime.formatIso(expiration),
							}))
						: [],
					state: AsyncResult.isFailure(links)
						? 'failed'
						: AsyncResult.isSuccess(links)
							? 'ready'
							: 'loading',
					busy:
						offline || h.props.instance.installStage !== 'installed' || h.isRunning(ShareAction),
					unpublishing,
					unpublishDescription: t(messages.unpublishDescription),
					unpublishConfirmation: t(messages.unpublishConfirmation),
				},
				onEmit: {
					Retry: () => Message.ClickedRetry(),
					Revoke: ({ inviteId }) => Message.ConfirmedRevoke({ inviteId }),
					Unpublish: () => Message.ConfirmedUnpublish(),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(ShareInviteLinks.layer, ShareAction.layer, RetryInviteLinks.layer),
		),
	)
