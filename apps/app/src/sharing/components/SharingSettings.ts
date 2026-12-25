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
import { commonMessages } from '@amberite/ui/utils/common-messages'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inviteUrl } from '../invite-url.ts'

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
	unpublishWarning: {
		id: 'installation-settings.unpublish-shared-instance.modal.admonition-header',
		defaultMessage: 'Unpublishing shared instance',
	},
})

const SharingLink = Schema.Struct({
	id: Schema.String,
	uses: Schema.Number,
	/** 0 for as many as come. */
	maxUses: Schema.Number,
	expiration: Schema.String,
})
type SharingLink = typeof SharingLink.Type

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	ClickedRevoke: { inviteId: Schema.String },
	ClosedRevoke: {},
	ConfirmedRevoke: {},
	ToggledUnpublish: { open: Schema.Boolean },
	ConfirmedUnpublish: {},
})
type Message = typeof Message.Type

const SharingSettingsEvents = UiSchema.TaggedEnum({
	/** Load the links again. */
	Retry: {},
	Revoke: { inviteId: Schema.String },
	/** The parent stops drawing this once there is no share. */
	Unpublish: {},
})

/** An invite is there twice: as a card on a narrow window, else in the table. */
type Place = 'card' | 'table'

/**
 * The Sharing page of an instance's and a server's settings: the invite links of its share, and the
 * way to unpublish it. It asks before each change, which the parent makes.
 */
export const SharingSettings = Html.component({
	name: 'SharingSettings',
	props: Schema.Struct({
		links: Schema.Array(SharingLink),
		state: Schema.Literals(['loading', 'ready', 'failed']),
		busy: Schema.Boolean,
		unpublishing: Schema.Boolean,
		unpublishDescription: Schema.String,
		unpublishConfirmation: Schema.String,
	}),
	model: Schema.Struct({
		revoke: Schema.Struct({ open: Schema.Boolean, inviteId: Schema.String }),
		confirming: Schema.Boolean,
	}),
	message: Message,
	events: SharingSettingsEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ revoke: { open: false, inviteId: '' }, confirming: false }),
	update: {
		ClickedRetry: ($) => $.emit(SharingSettingsEvents.Retry()),
		ClickedRevoke: ($, { inviteId }) => $.evolve({ revoke: { open: true, inviteId } }),
		ClosedRevoke: ($) => $.evolve({ revoke: { ...$.model.revoke, open: false } }),
		ConfirmedRevoke: ($) =>
			$.evolve({ revoke: { ...$.model.revoke, open: false } }).emit(
				SharingSettingsEvents.Revoke({ inviteId: $.model.revoke.inviteId }),
			),
		ToggledUnpublish: ($, { open }) => $.evolve({ confirming: open }),
		ConfirmedUnpublish: ($) => $.emit(SharingSettingsEvents.Unpublish()),
	},
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const ago = useRelativeTime(intl)
		const formatDate = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
		const { links, state, busy, unpublishing } = h.props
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
		const linkCode = ({ id }: SharingLink, place: Place) =>
			CopyCode(h, {
				key: `${place}:${id}`,
				props: { text: inviteUrl(id), displayText: `/${id}` },
			})
		const usesOf = ({ uses, maxUses }: SharingLink) =>
			h.span.children(
				h.span.class('font-medium text-primary').children(String(uses)),
				maxUses > 0 && ` / ${maxUses}`,
			)
		const expiry = ({ id, expiration }: SharingLink, place: Place) =>
			HoverTip(h, {
				key: `expiry:${place}:${id}`,
				text: formatDate(expiration),
				labelled: false,
				trigger: h.span.class('whitespace-nowrap').children(ago(expiration)),
			})
		const revokeButton = ({ id }: SharingLink, place: Place) =>
			Tooltip(h, {
				key: `revoke:${place}:${id}`,
				text: t(messages.revoke),
				trigger: IconButton(h, {
					type: 'quiet',
					label: t(messages.revokeWithCode, { code: id }),
					disabled: busy,
				})
					.class('text-secondary hover:!filter-none hover:text-red focus-visible:!filter-none')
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
			body: h.props.unpublishConfirmation,
		}).class('shadow-none')
		return h.div.class('flex flex-col gap-8').children(
			h.section.class('flex flex-col gap-4').children(
				heading(t(messages.activeInvites)),
				state === 'failed'
					? Admonition(h, {
							type: 'critical',
							header: t(messages.invitesError),
							actions: [
								Button(h)
									.on('click', Message.ClickedRetry())
									.children(t(commonMessages.retryButton)),
							],
						}).class('shadow-none')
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
										{ key: 'id', label: t(messages.inviteLink), width: 'clamp(11rem, 34%, 19rem)' },
										{ key: 'uses', label: t(messages.uses), width: 'clamp(7rem, 18%, 10rem)' },
										{ key: 'expiration', label: t(messages.expires), width: 'clamp(9rem, 28%, 14rem)' },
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
												state === 'ready'
													? t(messages.noInvites)
													: LoadingIndicator(h),
											),
									],
									cells: {
										id: ({ row }: { readonly row: SharingLink }) => [linkCode(row, 'table')],
										uses: ({ row }: { readonly row: SharingLink }) => [usesOf(row)],
										expiration: ({ row }: { readonly row: SharingLink }) => [expiry(row, 'table')],
										actions: ({ row }: { readonly row: SharingLink }) => [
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
				h.p.class('m-0 text-primary').children(h.props.unpublishDescription),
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
					}).class('shadow-none'),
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
					open: model.confirming,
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
