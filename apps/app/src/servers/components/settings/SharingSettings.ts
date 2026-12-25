import { Backend } from '@amberite/client-runtime/backend'
import { ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { engines, onEngine } from '../../../content/engineCall.ts'
import { SharingSettings as SharingSettingsLayout } from '../../../sharing/components/SharingSettings.ts'
import { answer } from '../../servers.ts'
import { PageEvents, pageProps, target, targetOf } from './calls.ts'

const messages = defineMessages({
	unpublishDescription: {
		id: 'server.settings.sharing.unpublish-share-description',
		defaultMessage:
			'Remove the shared instance for this server and stop sending content updates to players. Your server and its content will not be affected.',
	},
	unpublishConfirmation: {
		id: 'server.settings.sharing.unpublish-confirmation',
		defaultMessage:
			'This deletes the shared instance and disables its invite links. Players will stop receiving shared content updates. Your server and its content will remain available.',
	},
	notShared: {
		id: 'server.settings.sharing.not-shared',
		defaultMessage:
			'This world is not shared. Use Play server or Invite players on the Play page to publish its content.',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	ConfirmedRevoke: { inviteId: Schema.String },
	ConfirmedUnpublish: {},
	Done: {},
	Failed: { reason: Schema.String },
})

const done = answer(
	() => Message.Done(),
	(reason) => Message.Failed({ reason }),
)

/** Stops an invite link. */
class RevokeInvite extends Command.Service<RevokeInvite>()('servers/RevokeInvite', {
	args: { ...target, inviteId: Schema.String },
	success: Message,
	invalidates: ({ coreId, serverId }) => [ServerPlayers.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Backend, (backend) => (link) => backend.DeletePlayerLink(link).pipe(done)),
	)
}

class RetryInvites extends Command.Service<RetryInvites>()('servers/RetryInvites', {
	args: target,
	success: Message,
	invalidates: (server) => [ServerPlayers.entry(server)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Done())))
}

/** Deletes the server's own share. The server keeps its content. */
class UnpublishServer extends Command.Service<UnpublishServer>()('servers/UnpublishServer', {
	args: { ...target, coreName: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ coreId, coreName, serverId }) =>
					onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
						engine.UnpublishSharedInstance({ instanceId: serverId }),
					).pipe(
						Effect.provide(context),
						done,
					),
		),
	)
}

/** The invite links of the share a server made for its players, and the way to unpublish it. */
export const SharingSettings = Html.component({
	name: 'ServerSharingSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Null,
	message: Message,
	events: PageEvents,
	reads: { intl: I18n },
	queries: {
		invited: {
			query: ServerPlayers,
			args: ({ props }) => (props.server.sharedInstanceId === null ? undefined : targetOf(props)),
		},
	},
})
	.make({
		init: () => null,
		update: {
			ClickedRetry: ($) => $.run(RetryInvites.make(targetOf($.props))),
			ConfirmedRevoke: ($, { inviteId }) =>
				$.run(RevokeInvite.make({ ...targetOf($.props), inviteId })),
			ConfirmedUnpublish: ($) =>
				$.run(UnpublishServer.make({ ...targetOf($.props), coreName: $.props.coreName })),
			Done: ($) => $.model,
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
		view: (h) => {
			const t = h.reads.intl.formatMessage
			if (h.props.server.sharedInstanceId === null)
				return h.p.class('m-0 text-secondary').children(t(messages.notShared))
			const { invited } = h.queries
			const unpublishing = h.isRunning(UnpublishServer)
			return SharingSettingsLayout(h, {
				key: 'sharing',
				props: {
					links: AsyncResult.isSuccess(invited) ? invited.value.links : [],
					state: AsyncResult.isFailure(invited)
						? 'failed'
						: AsyncResult.isSuccess(invited)
							? 'ready'
							: 'loading',
					busy: h.props.server.installing || unpublishing || h.isRunning(RevokeInvite),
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
			Layer.mergeAll(
				ServerPlayers.layer,
				RevokeInvite.layer,
				RetryInvites.layer,
				UnpublishServer.layer,
			),
		),
	)
