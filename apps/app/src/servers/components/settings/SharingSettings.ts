import type { InviteLink } from '@amberite/contracts/backend'
import { Backend } from '@amberite/client-runtime/backend'
import { ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { Table } from '@amberite/ui/components/base/Table'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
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
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { engines, onEngine } from '../../../content/engineCall.ts'
import { inviteUrl } from '../../../sharing/invite-url.ts'
import { answer } from '../../servers.ts'
import { PageEvents, pageProps, target, targetOf } from './calls.ts'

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
	ConfirmedRevoke: {},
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
						answer(
							() => Message.Unpublished(),
							(reason) => Message.Failed({ reason }),
						),
					),
		),
	)
}

/** An invite is there twice: as a card on a narrow window, else in the table. */
type Place = 'card' | 'table'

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
		invited: {
			query: ServerPlayers,
			args: ({ props }) => (props.server.sharedInstanceId === null ? undefined : targetOf(props)),
		},
	},
})
	.make({
		init: () => ({ revoke: { open: false, inviteId: '' }, unpublishing: false }),
		update: {
			ClickedRetry: ($) => $.run(RetryInvites.make(targetOf($.props))),
			ClickedRevoke: ($, { inviteId }) => $.evolve({ revoke: { open: true, inviteId } }),
			ClosedRevoke: ($) => $.evolve({ revoke: { ...$.model.revoke, open: false } }),
			ConfirmedRevoke: ($) =>
				$.evolve({ revoke: { ...$.model.revoke, open: false } }).run(
					RevokeInvite.make({ ...targetOf($.props), inviteId: $.model.revoke.inviteId }),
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
			if (h.props.server.sharedInstanceId === null)
				return h.p.class('m-0 text-secondary').children(t(messages.notShared))
			const ago = useRelativeTime(intl)
			const formatDate = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
			const { invited } = h.queries
			const unpublishing = h.isRunning(UnpublishServer)
			const busy = h.props.server.installing || unpublishing || h.isRunning(RevokeInvite)
			const heading = (text: string) =>
				h.h3.class('m-0 text-lg font-semibold text-contrast').children(text)
			const fact = <R = never>(name: string, value: View.Content<Message, R>) =>
				h.div
					.class('flex flex-col gap-1')
					.children(h.span.class('text-sm font-semibold text-secondary').children(name), value)
			const cancel = (message: Message) =>
				Button(h, { type: 'outlined' })
					.on('click', message)
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton))
			const links = AsyncResult.isSuccess(invited) ? invited.value.links : []
			const linkCode = ({ id }: InviteLink, place: Place) =>
				CopyCode(h, {
					key: `${place}:${id}`,
					props: { text: inviteUrl(id), displayText: `/${id}` },
				})
			const usesOf = ({ uses, maxUses }: InviteLink) =>
				h.span.children(
					h.span.class('font-medium text-primary').children(String(uses)),
					maxUses > 0 && ` / ${maxUses}`,
				)
			const expiry = ({ id, expiration }: InviteLink, place: Place) =>
				HoverTip(h, {
					key: `expiry:${place}:${id}`,
					text: formatDate(expiration),
					labelled: false,
					trigger: h.span.class('whitespace-nowrap').children(ago(expiration)),
				})
			const revokeButton = ({ id }: InviteLink, place: Place) =>
				Tooltip(h, {
					key: `revoke:${place}:${id}`,
					text: t(messages.revoke),
					trigger: IconButton(h, {
						type: 'quiet',
						label: t(messages.revokeWithCode, { code: id }),
						disabled: busy,
					})
						.class('text-secondary hover:!filter-none hover:text-red')
						.on('click', Message.ClickedRevoke({ inviteId: id }))
						.children(XIcon(h).attr('aria-hidden', 'true')),
				})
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
					AsyncResult.isFailure(invited)
						? Admonition(h, {
								type: 'critical',
								header: t(messages.invitesError),
								actions: [
									Button(h)
										.on('click', Message.ClickedRetry())
										.children(t(commonMessages.retryButton)),
								],
							})
						: [
								links.length > 0 &&
									h.div.class('flex flex-col gap-3 sm:hidden').children(
										links.map((link) =>
											h.div
												.key(link.id)
												.class(
													'card-surface flex flex-col gap-3 rounded-[20px] border-surface-5 p-4 shadow-none',
												)
												.children(
													h.div
														.class('flex items-center justify-between gap-2')
														.children(linkCode(link, 'card'), revokeButton(link, 'card')),
													h.div
														.class('grid grid-cols-2 gap-3')
														.children(
															fact(t(messages.uses), usesOf(link)),
															fact(t(messages.expires), expiry(link, 'card')),
														),
												),
										),
									),
								h.div.class(links.length > 0 && 'hidden sm:block').children(
									Table(h, {
										columns: [
											{ key: 'id', label: t(messages.inviteLink), width: '34%' },
											{ key: 'uses', label: t(messages.uses), width: '18%' },
											{ key: 'expiration', label: t(messages.expires), width: '28%' },
											{
												key: 'actions',
												label: t(messages.actions),
												align: 'right',
												width: '5.5rem',
											},
										],
										data: links,
										noShadow: true,
										tableMinWidth: '36rem',
										emptyState: [
											h.div
												.class('flex h-40 items-center justify-center text-secondary')
												.children(
													AsyncResult.isSuccess(invited)
														? t(messages.noInvites)
														: LoadingIndicator(h),
												),
										],
										cells: {
											id: ({ row }: { readonly row: InviteLink }) => [linkCode(row, 'table')],
											uses: ({ row }: { readonly row: InviteLink }) => [usesOf(row)],
											expiration: ({ row }: { readonly row: InviteLink }) => [expiry(row, 'table')],
											actions: ({ row }: { readonly row: InviteLink }) => [
												h.div.class('flex justify-end').children(revokeButton(row, 'table')),
											],
										},
									}),
								),
							],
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
									.on('click', Message.ConfirmedRevoke())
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
				ServerPlayers.layer,
				RevokeInvite.layer,
				RetryInvites.layer,
				UnpublishServer.layer,
			),
		),
	)
