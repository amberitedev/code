import type { InviteLink } from '@amberite/contracts/backend'
import { Backend } from '@amberite/client-runtime/backend'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { Table } from '@amberite/ui/components/base/Table'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { engines, onEngine } from '../../../content/engineCall.ts'
import { inviteUrl } from '../../../sharing/invite-url.ts'
import { answer } from '../../servers.ts'
import { PageEvents, pageProps, ServerInvites, target, targetOf } from './calls.ts'

const messages = defineMessages({
	activeInvites: {
		id: 'instance.settings.sharing.active-invites.title',
		defaultMessage: 'Active invites',
	},
	inviteLink: {
		id: 'instance.settings.sharing.active-invites.code',
		defaultMessage: 'Invite link',
	},
	uses: { id: 'instance.settings.sharing.active-invites.uses', defaultMessage: 'Uses' },
	expires: { id: 'instance.settings.sharing.active-invites.expires', defaultMessage: 'Expires' },
	actions: { id: 'instance.settings.sharing.active-invites.actions', defaultMessage: 'Actions' },
	noInvites: {
		id: 'instance.settings.sharing.active-invites.empty',
		defaultMessage: 'There are no active invites.',
	},
	invitesError: {
		id: 'server.settings.sharing.invites-error',
		defaultMessage: 'Failed to load active invites',
	},
	revoke: {
		id: 'instance.settings.sharing.active-invites.revoke',
		defaultMessage: 'Revoke invite',
	},
	revokeWithCode: {
		id: 'instance.settings.sharing.active-invites.revoke-with-code',
		defaultMessage: 'Revoke invite {code}',
	},
	revokeWarning: {
		id: 'instance.settings.sharing.revoke-invite.admonition-header',
		defaultMessage: 'This action cannot be undone',
	},
	revokeBody: {
		id: 'instance.settings.sharing.revoke-invite.admonition-body',
		defaultMessage:
			'The invite link <monospace>{code}</monospace> will stop working immediately. People who already joined will keep access.',
	},
	unpublishTitle: {
		id: 'installation-settings.shared-instance.title',
		defaultMessage: 'Unpublish instance',
	},
	unpublish: {
		id: 'installation-settings.shared-instance.unpublish-button',
		defaultMessage: 'Unpublish shared instance',
	},
	unpublishing: {
		id: 'installation-settings.shared-instance.unpublishing-button',
		defaultMessage: 'Unpublishing...',
	},
	unpublishDescription: {
		id: 'server.settings.sharing.unpublish-share-description',
		defaultMessage:
			'Remove the shared instance for this server and stop sending content updates to players. Your server and its content will not be affected.',
	},
	unpublishWarning: {
		id: 'installation-settings.unpublish-shared-instance.modal.admonition-header',
		defaultMessage: 'Unpublishing shared instance',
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
	ClickedRevoke: { inviteId: Schema.String },
	ClosedRevoke: {},
	ConfirmedRevoke: { shareId: Schema.String },
	ToggledUnpublish: { open: Schema.Boolean },
	ConfirmedUnpublish: {},
	Unpublished: {},
	Done: {},
	Failed: { reason: Schema.String },
})
type Message = typeof Message.Type

const done = answer(
	() => Message.Done(),
	(reason) => Message.Failed({ reason }),
)

/** Stops an invite link. */
class RevokeInvite extends Command.Service<RevokeInvite>()('servers/RevokeInvite', {
	args: { shareId: Schema.String, inviteId: Schema.String },
	success: Message,
	invalidates: ({ shareId }) => [ServerInvites.entry({ shareId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ shareId, inviteId }) =>
					backend.DeleteInvite({ id: shareId, inviteId }).pipe(done),
		),
	)
}

class RetryInvites extends Command.Service<RetryInvites>()('servers/RetryInvites', {
	args: { shareId: Schema.String },
	success: Message,
	invalidates: ({ shareId }) => [ServerInvites.entry({ shareId })],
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
						answer(
							() => Message.Unpublished(),
							(reason) => Message.Failed({ reason }),
						),
					),
		),
	)
}

/** The invite links of the share a server made for its players, and the way to unpublish it. */
export const SharingSettings = Html.component({
	name: 'ServerSharingSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({
		revoke: Schema.Struct({ open: Schema.Boolean, inviteId: Schema.String }),
		unpublishing: Schema.Boolean,
	}),
	message: Message,
	events: PageEvents,
	reads: { intl: I18n },
	queries: {
		invites: {
			query: ServerInvites,
			args: ({ props }) =>
				props.server.sharedInstanceId === null
					? undefined
					: { shareId: props.server.sharedInstanceId },
		},
	},
})
	.make({
		init: () => ({ revoke: { open: false, inviteId: '' }, unpublishing: false }),
		update: {
			ClickedRetry: ($) =>
				$.props.server.sharedInstanceId === null
					? $.model
					: $.run(RetryInvites.make({ shareId: $.props.server.sharedInstanceId })),
			ClickedRevoke: ($, { inviteId }) => $.evolve({ revoke: { open: true, inviteId } }),
			ClosedRevoke: ($) => $.evolve({ revoke: { ...$.model.revoke, open: false } }),
			ConfirmedRevoke: ($, { shareId }) =>
				$.evolve({ revoke: { ...$.model.revoke, open: false } }).run(
					RevokeInvite.make({ shareId, inviteId: $.model.revoke.inviteId }),
				),
			ToggledUnpublish: ($, { open }) => $.evolve({ unpublishing: open }),
			ConfirmedUnpublish: ($) =>
				$.run(UnpublishServer.make({ ...targetOf($.props), coreName: $.props.coreName })),
			Unpublished: ($) => $.evolve({ unpublishing: false }),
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
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const shareId = h.props.server.sharedInstanceId
			if (shareId === null) return h.p.class('m-0 text-secondary').children(t(messages.notShared))
			const ago = useRelativeTime(intl)
			const formatDate = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
			const { invites } = h.queries
			const unpublishing = h.isRunning(UnpublishServer)
			const busy = h.props.server.installing || unpublishing || h.isRunning(RevokeInvite)
			const heading = (text: string) =>
				h.h3.class('m-0 text-lg font-semibold text-contrast').children(text)
			const cancel = (message: Message) =>
				Button(h, { type: 'outlined' })
					.on('click', message)
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton))
			// Written inside the windows' slots, the requirements of these would infer as `any`.
			const revokeBody = IntlFormatted(h, {
				intl,
				messageId: messages.revokeBody,
				values: { code: `/${model.revoke.inviteId}` },
				tags: { monospace: (chunks) => h.code.class('font-mono').children(chunks) },
			})
			const unpublishWarning = Admonition(h, {
				type: 'warning',
				header: t(messages.unpublishWarning),
				body: t(messages.unpublishConfirmation),
			})
			return h.div.class('flex flex-col gap-8').children(
				h.section.class('flex flex-col gap-4').children(
					heading(t(messages.activeInvites)),
					AsyncResult.isFailure(invites)
						? Admonition(h, {
								type: 'critical',
								header: t(messages.invitesError),
								actions: [
									Button(h)
										.on('click', Message.ClickedRetry())
										.children(t(commonMessages.retryButton)),
								],
							})
						: Table(h, {
								columns: [
									{ key: 'id', label: t(messages.inviteLink), width: '34%' },
									{ key: 'uses', label: t(messages.uses), width: '18%' },
									{ key: 'expiration', label: t(messages.expires), width: '28%' },
									{ key: 'actions', label: t(messages.actions), align: 'right', width: '5.5rem' },
								],
								data: AsyncResult.isSuccess(invites) ? invites.value : [],
								tableMinWidth: '36rem',
								emptyState: [
									h.div
										.class('flex h-40 items-center justify-center text-secondary')
										.children(
											t(
												AsyncResult.isSuccess(invites)
													? messages.noInvites
													: commonMessages.loadingLabel,
											),
										),
								],
								cells: {
									id: ({ row }: { readonly row: InviteLink }) => [
										CopyCode(h, {
											key: row.id,
											props: { text: inviteUrl(row.id), displayText: `/${row.id}` },
										}),
									],
									uses: ({ row }: { readonly row: InviteLink }) => [
										h.span.class('font-medium text-primary').children(String(row.uses)),
										row.maxUses > 0 && h.span.children(` / ${row.maxUses}`),
									],
									expiration: ({ row }: { readonly row: InviteLink }) => [
										h.span
											.class('whitespace-nowrap')
											.attr('title', formatDate(row.expiration))
											.children(ago(row.expiration)),
									],
									actions: ({ row }: { readonly row: InviteLink }) => [
										h.div.class('flex justify-end').children(
											IconButton(h, {
												type: 'quiet',
												label: t(messages.revokeWithCode, { code: row.id }),
												disabled: busy,
											})
												.class('text-secondary hover:!filter-none hover:text-red')
												.on('click', Message.ClickedRevoke({ inviteId: row.id }))
												.children(XIcon(h).attr('aria-hidden', 'true')),
										),
									],
								},
							}),
				),
				h.section.class('flex flex-col gap-2.5').children(
					heading(t(messages.unpublishTitle)),
					h.div.children(
						Button(h, { type: 'colored', color: 'orange', disabled: busy })
							.on('click', Message.ToggledUnpublish({ open: true }))
							.children(
								UnlinkIcon(h).attr('aria-hidden', 'true'),
								t(unpublishing ? messages.unpublishing : messages.unpublish),
							),
					),
					h.p.class('m-0 text-primary').children(t(messages.unpublishDescription)),
				),
				NewModal(h, {
					key: 'revoke',
					props: {
						open: model.revoke.open,
						header: t(messages.revoke),
						fade: 'danger',
						maxWidth: '500px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.ClosedRevoke(), AfterHide: () => undefined },
					slots: {
						body: Admonition(h, {
							type: 'critical',
							header: t(messages.revokeWarning),
							children: [revokeBody],
						}),
						actions: h.div
							.class('flex justify-end gap-2')
							.children(
								cancel(Message.ClosedRevoke()),
								Button(h, { type: 'colored', color: 'red', disabled: busy })
									.on('click', Message.ConfirmedRevoke({ shareId }))
									.children(XIcon(h).attr('aria-hidden', 'true'), t(messages.revoke)),
							),
					},
				}),
				NewModal(h, {
					key: 'unpublish',
					props: {
						open: model.unpublishing,
						header: t(messages.unpublish),
						fade: 'warning',
						maxWidth: '500px',
						hasActions: true,
					},
					onEmit: {
						Hide: () => Message.ToggledUnpublish({ open: false }),
						AfterHide: () => undefined,
					},
					slots: {
						body: unpublishWarning,
						actions: h.div.class('flex justify-end gap-2').children(
							cancel(Message.ToggledUnpublish({ open: false })),
							Button(h, { type: 'colored', color: 'orange', disabled: busy })
								.on('click', Message.ConfirmedUnpublish())
								.children(
									UnlinkIcon(h).attr('aria-hidden', 'true'),
									t(unpublishing ? messages.unpublishing : messages.unpublish),
								),
						),
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerInvites.layer,
				RevokeInvite.layer,
				RetryInvites.layer,
				UnpublishServer.layer,
			),
		),
	)
