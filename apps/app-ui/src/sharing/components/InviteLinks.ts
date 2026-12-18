import { ShareInviteLinks } from '@amberite/client-runtime/queries/sharing'
import { IconButton } from '@amberite/effect-ui/components/base/buttons/IconButton'
import { CopyCode } from '@amberite/effect-ui/components/base/CopyCode'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { useRelativeTime } from '@amberite/effect-ui/composables/how-ago'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { inviteUrl } from '../invite-url.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	title: { id: 'app.instance.share.invite-links.title', defaultMessage: 'Invite links' },
	uses: { id: 'sharing.invite-links.uses', defaultMessage: '{uses} / {max} uses' },
	unlimitedUses: {
		id: 'sharing.invite-links.unlimited-uses',
		defaultMessage: '{uses, plural, one {# use} other {# uses}}',
	},
	expires: { id: 'sharing.invite-links.expires', defaultMessage: 'Expires {when}' },
	revoke: { id: 'app.instance.share.invite-links.revoke', defaultMessage: 'Revoke link' },
	revokeTitle: {
		id: 'instance.settings.sharing.revoke-invite.header',
		defaultMessage: 'Revoke invite',
	},
	revokeDescription: {
		id: 'sharing.invite-links.revoke-description',
		defaultMessage:
			'The invite link /{code} stops working immediately. People who already joined keep access.',
	},
	failed: {
		id: 'sharing.invite-links.failed',
		defaultMessage: 'Could not change the invite links',
	},
})

const Message = UiSchema.TaggedEnum({
	Acted: {},
	FailedAction: { reason: Schema.String },
	ClickedRevoke: { inviteId: Schema.String },
	ConfirmedRevoke: {},
	ClosedConfirm: {},
})

/** The owner's invite links that still work, to copy or revoke. Draws nothing while there are none. */
export const InviteLinksNoDeps = Html.component({
	name: 'InviteLinks',
	props: Schema.Struct({ instanceId: Schema.String }),
	/** The link the owner asked to revoke, until they confirm. */
	model: Schema.Struct({ revoking: Schema.NullOr(Schema.String) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		links: { query: ShareInviteLinks, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => ({ revoking: null }),
	update: {
		ClickedRevoke: ($, { inviteId }) => $.evolve({ revoking: inviteId }),
		ClosedConfirm: ($) => $.evolve({ revoking: null }),
		ConfirmedRevoke: ($) => {
			const inviteId = $.model.revoking
			if (inviteId === null) return $.model
			return $.evolve({ revoking: null }).run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'RevokeLink', inviteId },
				}),
			)
		},
		Acted: ($) => $.model,
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.failed),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const ago = useRelativeTime(h.reads.intl)
		const links = AsyncResult.isSuccess(h.queries.links) ? h.queries.links.value : []
		return h.section.class('flex flex-col gap-3').children(
			ConfirmModal(h, {
				key: 'revoke',
				props: {
					open: model.revoking !== null,
					title: t(messages.revokeTitle),
					description: t(messages.revokeDescription, { code: model.revoking ?? '' }),
					proceedIcon: XIcon,
					proceedLabel: t(messages.revokeTitle),
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedRevoke(),
					Hide: () => Message.ClosedConfirm(),
					AfterHide: () => undefined,
				},
			}),
			links.length > 0 && [
				h.h2.class('m-0 text-lg font-semibold text-contrast').children(t(messages.title)),
				h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
					links.map((link) =>
						h.li
							.key(link.id)
							.class('flex items-center gap-4 rounded-xl bg-surface-3 px-4 py-2')
							.children(
								CopyCode(h, {
									key: link.id,
									props: { text: inviteUrl(link.id), displayText: `/${link.id}` },
								}),
								h.span
									.class('text-secondary')
									.children(
										link.maxUses > 0
											? t(messages.uses, { uses: link.uses, max: link.maxUses })
											: t(messages.unlimitedUses, { uses: link.uses }),
									),
								h.span
									.class('text-secondary')
									.children(
										t(messages.expires, { when: ago(DateTime.toEpochMillis(link.expiration)) }),
									),
								IconButton(h, { label: t(messages.revoke), type: 'quiet' })
									.class('ml-auto')
									.on('click', Message.ClickedRevoke({ inviteId: link.id }))
									.children(XIcon(h)),
							),
					),
				),
			],
		)
	},
})

export const InviteLinks = InviteLinksNoDeps.pipe(
	Component.provide(Layer.mergeAll(ShareInviteLinks.layer, ShareAction.layer)),
)
