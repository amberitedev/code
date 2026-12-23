import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchNotifications } from '@amberite/client-runtime/queries/friends'
import { InstalledShares } from '@amberite/client-runtime/queries/sharing'
import type { Notification } from '@amberite/contracts/backend'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { JoinShare } from './JoinShare.ts'

const messages = defineMessages({
	invited: { id: 'sharing.invite.invited', defaultMessage: '{name} invited you to play' },
	someone: { id: 'sharing.invite.someone', defaultMessage: 'Someone' },
	review: { id: 'sharing.invite.review', defaultMessage: 'Review' },
	decline: { id: 'sharing.invite.decline', defaultMessage: 'Decline' },
	dismiss: { id: 'sharing.invite.dismiss', defaultMessage: 'Dismiss' },
})

/** What the backend puts in a `shared_instance_invite` notification. */
const InviteBody = Schema.Struct({
	type: Schema.Literal('shared_instance_invite'),
	shared_instance_id: Schema.String,
	shared_instance_name: Schema.String,
	invited_by_username: Schema.optional(Schema.NullOr(Schema.String)),
	invited_by_avatar_url: Schema.optional(Schema.NullOr(Schema.String)),
})

const Invite = Schema.Struct({
	notificationId: Schema.String,
	sharedInstanceId: Schema.String,
	name: Schema.String,
	inviter: Schema.NullOr(Schema.String),
	avatar: Schema.NullOr(Schema.String),
})
type Invite = typeof Invite.Type

const decodeInviteBody = Schema.decodeUnknownOption(InviteBody)

/** The share invites among the unread notifications, oldest first, as toasts show them. */
export const invites = (notifications: ReadonlyArray<Notification>): ReadonlyArray<Invite> =>
	notifications.toReversed().flatMap((notification) =>
		Option.match(decodeInviteBody(notification.body), {
			onNone: () => [],
			onSome: (body) => [
				{
					notificationId: notification.id,
					sharedInstanceId: body.shared_instance_id,
					name: body.shared_instance_name,
					inviter: body.invited_by_username ?? null,
					avatar: body.invited_by_avatar_url ?? null,
				},
			],
		}),
	)

const Message = UiSchema.TaggedEnum({
	ClickedReview: { invite: Invite },
	ClickedDecline: { invite: Invite },
	ClickedDismiss: { notificationId: Schema.String },
	ClosedReview: {},
	JoinedShare: {},
})

/** Turns down an invite, or marks a joined one read. The list follows on its own. */
export class AnswerInvite extends Command.Service<AnswerInvite>()('sharing/AnswerInvite', {
	args: { invite: Invite, joined: Schema.Boolean },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ invite, joined }) =>
					(joined
						? desktop.ReadNotification({ id: invite.notificationId })
						: desktop.DeclineShareInvite({ sharedInstanceId: invite.sharedInstanceId })
					).pipe(Effect.catch((error) => Effect.logWarning('Could not answer the invite', error))),
		),
	)
}

/**
 * Invites to shares, as toasts that stay until answered: Review opens the install, Decline turns
 * the invite down. Unread invites from while the App was closed show too.
 */
export const ShareInvitesNoDeps = Html.component({
	name: 'ShareInvites',
	model: Schema.Struct({
		reviewing: Schema.NullOr(Invite),
		dismissed: Schema.Array(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		notifications: { query: WatchNotifications, args: () => ({}) },
		installed: { query: InstalledShares, args: () => ({}) },
	},
}).make({
	init: () => ({ reviewing: null, dismissed: [] }),
	update: {
		ClickedReview: ($, { invite }) => $.evolve({ reviewing: invite }),
		ClickedDecline: ($, { invite }) => $.run(AnswerInvite.make({ invite, joined: false })),
		ClickedDismiss: ($, { notificationId }) =>
			$.evolve({ dismissed: (dismissed) => [...dismissed, notificationId] }),
		ClosedReview: ($) => $.evolve({ reviewing: null }),
		JoinedShare: ($) =>
			$.model.reviewing === null
				? $.model
				: $.run(AnswerInvite.make({ invite: $.model.reviewing, joined: true })),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		// Joining another way reads the invite on the backend but not in this App's list.
		const installed = AsyncResult.isSuccess(h.queries.installed) ? h.queries.installed.value : []
		const shown = AsyncResult.isSuccess(h.queries.notifications)
			? invites(h.queries.notifications.value).filter(
					(invite) =>
						!model.dismissed.includes(invite.notificationId) &&
						!installed.includes(invite.sharedInstanceId),
				)
			: []
		return h.div.class('contents').children(
			shown.length > 0 &&
				h.section
					.attr('aria-label', 'Invites')
					.class('fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2')
					.children(
						shown.map((invite) =>
							h.div
								.key(invite.notificationId)
								.attr('role', 'status')
								.class(
									'card-shadow flex flex-col gap-3 rounded-xl border border-solid border-surface-5 bg-bg-raised p-4',
								)
								.children(
									h.div.class('flex items-start gap-3').children(
										UserAvatar(h, { key: invite.notificationId, src: invite.avatar, size: '36px' }),
										h.div
											.class('flex min-w-0 flex-1 flex-col')
											.children(
												h.span.class('truncate font-semibold text-contrast').children(invite.name),
												h.span
													.class('text-sm text-secondary')
													.children(
														t(messages.invited, { name: invite.inviter ?? t(messages.someone) }),
													),
											),
										IconButton(h, { label: t(messages.dismiss), type: 'quiet', size: 'sm' })
											.on(
												'click',
												Message.ClickedDismiss({ notificationId: invite.notificationId }),
											)
											.children(XIcon(h)),
									),
									h.div
										.class('flex justify-end gap-2')
										.children(
											Button(h, { size: 'sm' })
												.on('click', Message.ClickedDecline({ invite }))
												.children(t(messages.decline)),
											Button(h, { size: 'sm', type: 'colored', color: 'brand' })
												.on('click', Message.ClickedReview({ invite }))
												.children(t(messages.review)),
										),
								),
						),
					),
			model.reviewing !== null &&
				JoinShare(h, {
					key: model.reviewing.notificationId,
					props: {
						source: {
							_tag: 'Pending',
							sharedInstanceId: model.reviewing.sharedInstanceId,
							name: model.reviewing.name,
						},
					},
					onEmit: {
						Closed: () => Message.ClosedReview(),
						Joined: () => Message.JoinedShare(),
						Accepted: () => undefined,
						Skipped: () => undefined,
					},
				}),
		)
	},
})

export const ShareInvites = ShareInvitesNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WatchNotifications.layer, InstalledShares.layer, AnswerInvite.layer),
	),
)
