import { ShareInviteLinks } from '@amberite/client-runtime/queries/sharing'
import type { SharedInstanceInvite } from '@amberite/contracts/engine'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { Table } from '@amberite/ui/components/base/Table'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inviteUrl } from '../invite-url.ts'
import { ShareFailed, shareFailedNotification } from '../share-errors.ts'
import { RevokeInviteModal } from './share-modals.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	title: { id: 'app.instance.share.invite-links.title', defaultMessage: 'Invite links' },
	link: { id: 'app.instance.share.invite-links.link', defaultMessage: 'Link' },
	uses: { id: 'app.instance.share.invite-links.uses', defaultMessage: 'Uses' },
	expires: { id: 'app.instance.share.invite-links.expires', defaultMessage: 'Expires' },
	revoke: { id: 'app.instance.share.invite-links.revoke', defaultMessage: 'Revoke link' },
	revokeWithCode: {
		id: 'app.instance.share.invite-links.revoke-with-code',
		defaultMessage: 'Revoke link {code}',
	},
})

type LinkRow = SharedInstanceInvite & { readonly actions: null }

const Message = UiSchema.TaggedEnum({
	ClickedRevoke: { inviteId: Schema.String },
	ConfirmedRevoke: {},
	ClosedConfirm: {},
	Revoked: { inviteId: Schema.String },
	Failed: { error: ShareFailed },
})

const InviteLinksEvents = UiSchema.TaggedEnum({ Revoked: { inviteId: Schema.String } })

/** The owner's invite links that still work, to copy or revoke. Draws nothing while there are none. */
export const InviteLinksNoDeps = Html.component({
	name: 'InviteLinks',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Struct({
		/** The link the owner asked to revoke, which stays while the dialog closes. */
		revoking: Schema.String,
		confirming: Schema.Boolean,
	}),
	message: Message,
	events: InviteLinksEvents,
	reads: { intl: I18n },
	queries: {
		links: { query: ShareInviteLinks, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => ({ revoking: '', confirming: false }),
	update: {
		ClickedRevoke: ($, { inviteId }) => $.set({ revoking: inviteId, confirming: true }),
		ClosedConfirm: ($) => $.evolve({ confirming: false }),
		ConfirmedRevoke: ($) => {
			const inviteId = $.model.revoking
			return $.evolve({ confirming: false }).run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'RevokeLink', inviteId },
				}).pipe(
					Command.match({
						onSuccess: () => Message.Revoked({ inviteId }),
						onFailure: (error) => Message.Failed({ error }),
					}),
				),
			)
		},
		Revoked: ($, { inviteId }) => $.emit(InviteLinksEvents.Revoked({ inviteId })),
		Failed: ($, { error }) =>
			$.send(Notifications, shareFailedNotification($.reads.intl, error, true)),
	},
	view: (h, model) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const relative = useRelativeTime(intl)
		const dateTime = useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })
		const links = AsyncResult.isSuccess(h.queries.links) ? h.queries.links.value : []
		return h.div.class('contents').children(
			RevokeInviteModal(h, {
				intl,
				open: model.confirming,
				code: model.revoking,
				onHide: Message.ClosedConfirm(),
				onConfirm: Message.ConfirmedRevoke(),
			}),
			links.length > 0 &&
				h.section
					.key('links')
					.attr('aria-labelledby', 'invite-links-title')
					.class('mt-2 flex flex-col gap-3')
					.children(
						h.h2
							.attr('id', 'invite-links-title')
							.class('m-0 text-lg font-semibold text-contrast')
							.children(t(messages.title)),
						Table<
							typeof Message.Type,
							'id' | 'uses' | 'expiration' | 'actions',
							LinkRow,
							Component.Requirements<typeof CopyCode>
						>(h, {
							columns: [
								{ key: 'id', label: t(messages.link), width: '34%' },
								{ key: 'uses', label: t(messages.uses), width: '18%' },
								{ key: 'expiration', label: t(messages.expires), width: '28%' },
								{ key: 'actions', label: '', align: 'right' },
							],
							data: links.map((link) => ({ ...link, actions: null })),
							tableMinWidth: '36rem',
							cells: {
								id: ({ row }) => [
									CopyCode(h, {
										key: row.id,
										props: { text: inviteUrl(row.id), displayText: `/${row.id}` },
									}),
								],
								uses: ({ row }) => [
									h.span.class('font-medium text-primary').children(String(row.uses)),
									h.span.children(` / ${row.maxUses}`),
								],
								expiration: ({ row }) => {
									const at = DateTime.toEpochMillis(row.expiration)
									return [
										Tooltip(h, {
											key: `expires-${row.id}`,
											text: dateTime(at),
											trigger: h.a
												.class('cursor-default whitespace-nowrap text-inherit')
												.children(relative(at)),
										}),
									]
								},
								actions: ({ row }) => [
									h.div.class('flex justify-end').children(
										Tooltip(h, {
											key: `revoke-${row.id}`,
											text: t(messages.revoke),
											trigger: IconButton(h, {
												label: t(messages.revokeWithCode, { code: row.id }),
												type: 'quiet',
												disabled: h.isRunning(ShareAction),
											})
												.class(
													'text-secondary hover:!filter-none hover:text-red focus-visible:!filter-none',
												)
												.on('click', Message.ClickedRevoke({ inviteId: row.id }))
												.children(XIcon(h).attr('aria-hidden', 'true')),
										}),
									),
								],
							},
						}),
					),
		)
	},
})

export const InviteLinks = InviteLinksNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareInviteLinks.layer, ShareAction.layer)),
)
