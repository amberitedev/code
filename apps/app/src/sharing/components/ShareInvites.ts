import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchNotifications } from '@amberite/client-runtime/queries/friends'
import { InstalledShares, ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import type { Notification } from '@amberite/contracts/backend'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { failedShareInstall, InstallShare, JoinShare } from './JoinShare.ts'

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

const pendingSource = ({ sharedInstanceId, name }: Invite) =>
	({ _tag: 'Pending', sharedInstanceId, name }) as const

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
	ClosedReview: { deleted: Schema.Boolean },
	AcceptedShare: { invite: Invite, preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	JoinedShare: { invite: Invite },
	FailedShare: { notificationId: Schema.String, reason: Schema.String },
})

/** Turns down an invite, or marks read one that was used or whose share is gone. The list follows on its own. */
export class AnswerInvite extends Command.Service<AnswerInvite>()('sharing/AnswerInvite', {
	args: { invite: Invite, outcome: Schema.Literals(['declined', 'read']) },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ invite, outcome }) =>
					(outcome === 'read'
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
		ClickedDecline: ($, { invite }) => $.run(AnswerInvite.make({ invite, outcome: 'declined' })),
		ClickedDismiss: ($, { notificationId }) =>
			$.evolve({ dismissed: (dismissed) => [...dismissed, notificationId] }),
		ClosedReview: ($, { deleted }) => {
			const invite = $.model.reviewing
			const closed = $.evolve({ reviewing: null })
			return deleted && invite !== null
				? closed.run(AnswerInvite.make({ invite, outcome: 'read' }))
				: closed
		},
		// The toast goes with the modal, and comes back if the install fails.
		AcceptedShare: ($, { invite, preview, sandbox }) =>
			$.evolve({ dismissed: (dismissed) => [...dismissed, invite.notificationId] }).run(
				InstallShare.make({ source: pendingSource(invite), preview, sandbox }).pipe(
					Command.match({
						onSuccess: () => Message.JoinedShare({ invite }),
						onFailure: ({ reason }) =>
							Message.FailedShare({ notificationId: invite.notificationId, reason }),
					}),
				),
			),
		JoinedShare: ($, { invite }) => $.run(AnswerInvite.make({ invite, outcome: 'read' })),
		FailedShare: ($, { notificationId, reason }) =>
			$.evolve({
				dismissed: (dismissed) => dismissed.filter((id) => id !== notificationId),
			}).send(Notifications, failedShareInstall($.reads.intl, reason)),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { reviewing } = model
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
			reviewing !== null &&
				JoinShare(h, {
					key: reviewing.notificationId,
					props: {
						source: pendingSource(reviewing),
						...(reviewing.inviter === null
							? {}
							: { inviter: { name: reviewing.inviter, avatar: reviewing.avatar } }),
					},
					onEmit: {
						Closed: ({ deleted }) => Message.ClosedReview({ deleted }),
						Accepted: (accepted) => Message.AcceptedShare({ invite: reviewing, ...accepted }),
						Skipped: () => undefined,
					},
				}),
		)
	},
})

export const ShareInvites = ShareInvitesNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchNotifications.layer,
			InstalledShares.layer,
			AnswerInvite.layer,
			InstallShare.layer,
		),
	),
)
