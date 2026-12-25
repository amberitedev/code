import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchNotifications } from '@amberite/client-runtime/queries/friends'
import { InstalledShares, ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import type { Notification } from '@amberite/contracts/backend'
import { IconConfig } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { PopupNotification } from '@amberite/ui/components/nav/PopupNotificationPanel'
import { InstanceInviteToast } from '@amberite/ui/components/notifications/NotificationToast'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { minecraftNameOf, nameOf } from '@amberite/ui/utils/names'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { drawnIcon } from '../../playing/components/DrawnIcon.ts'
import { AppRoute } from '../../routes.ts'
import { ShareFailed, shareFailedNotification } from '../share-errors.ts'
import { InstallShare, JoinShare } from './JoinShare.ts'

/** What the backend puts in a `shared_instance_invite` notification. */
const InviteBody = Schema.Struct({
	type: Schema.Literal('shared_instance_invite'),
	shared_instance_id: Schema.String,
	shared_instance_name: Schema.String,
	shared_instance_icon: Schema.optional(Schema.NullOr(Schema.String)),
	shared_instance_icon_config: Schema.optional(Schema.NullOr(IconConfig)),
	invited_by: Schema.optional(Schema.NullOr(Schema.String)),
	invited_by_username: Schema.optional(Schema.NullOr(Schema.String)),
	invited_by_display_name: Schema.optional(Schema.NullOr(Schema.String)),
	invited_by_avatar_url: Schema.optional(Schema.NullOr(Schema.String)),
})

const Invite = Schema.Struct({
	notificationId: Schema.String,
	sharedInstanceId: Schema.String,
	name: Schema.String,
	icon: Schema.NullOr(Schema.String),
	iconConfig: Schema.NullOr(IconConfig),
	inviterId: Schema.NullOr(Schema.String),
	inviter: Schema.NullOr(Schema.Struct({ username: Schema.String, name: Schema.String })),
	avatar: Schema.NullOr(Schema.String),
})
type Invite = typeof Invite.Type

const pendingSource = ({ sharedInstanceId, name, inviterId, icon, iconConfig }: Invite) =>
	({
		_tag: 'Pending',
		sharedInstanceId,
		name,
		managerId: inviterId,
		icon,
		iconConfig,
	}) as const

/** Whom an invite is from, by both names: anyone can go by a friend's name. */
const inviterOf = (body: typeof InviteBody.Type) => {
	const username = body.invited_by_username ?? null
	if (username === null) return null
	const named = { username, displayName: body.invited_by_display_name ?? null }
	const minecraftName = minecraftNameOf(named)
	return {
		username,
		name: minecraftName === null ? username : `${nameOf(named)} (${minecraftName})`,
	}
}

const decodeInviteBody = Schema.decodeUnknownOption(InviteBody)

/** The share invites among the unread notifications, oldest first. The same invite sent twice counts once. */
export const invites = (notifications: ReadonlyArray<Notification>): ReadonlyArray<Invite> => {
	const all = notifications.toReversed().flatMap((notification) =>
		Option.match(decodeInviteBody(notification.body), {
			onNone: () => [],
			onSome: (body) => [
				{
					notificationId: notification.id,
					sharedInstanceId: body.shared_instance_id,
					name: body.shared_instance_name,
					icon: body.shared_instance_icon ?? null,
					iconConfig: body.shared_instance_icon_config ?? null,
					inviterId: body.invited_by ?? null,
					inviter: inviterOf(body),
					avatar: body.invited_by_avatar_url ?? null,
				},
			],
		}),
	)
	return all.filter(
		(invite, index) =>
			all.findIndex(
				(other) =>
					other.sharedInstanceId === invite.sharedInstanceId &&
					other.inviterId === invite.inviterId &&
					other.name === invite.name,
			) === index,
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedReview: { invite: Invite },
	ClickedDecline: { invite: Invite },
	ClickedDismiss: { notificationId: Schema.String },
	ClickedInviter: { username: Schema.String },
	ClosedReview: { deleted: Schema.Boolean },
	AcceptedShare: { invite: Invite, preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	JoinedShare: { invite: Invite },
	FailedShare: { invite: Invite, failed: ShareFailed },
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
 * Invites to shares, as popups that stay until answered: Review opens the install, Decline turns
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
		ClickedInviter: ($, { username }) =>
			$.run(
				Router.push(AppRoute, { _tag: 'User', params: { user: username }, search: {} }).pipe(
					Command.asNoop,
				),
			),
		ClosedReview: ($, { deleted }) => {
			const invite = $.model.reviewing
			const closed = $.evolve({ reviewing: null })
			return deleted && invite !== null
				? closed.run(AnswerInvite.make({ invite, outcome: 'read' }))
				: closed
		},
		// The popup goes with the modal, and comes back if the install fails.
		AcceptedShare: ($, { invite, preview, sandbox }) =>
			$.evolve({ dismissed: (dismissed) => [...dismissed, invite.notificationId] }).run(
				InstallShare.make({ source: pendingSource(invite), preview, sandbox }).pipe(
					Command.match({
						onSuccess: () => Message.JoinedShare({ invite }),
						onFailure: (failed) => Message.FailedShare({ invite, failed }),
					}),
				),
			),
		JoinedShare: ($, { invite }) => $.run(AnswerInvite.make({ invite, outcome: 'read' })),
		FailedShare: ($, { invite, failed }) => {
			const told = $.send(Notifications, shareFailedNotification($.reads.intl, failed))
			// Unknown files are only found once the invite is accepted.
			return failed.kind === 'deleted' || failed.kind === 'unknownFiles'
				? told.run(AnswerInvite.make({ invite, outcome: 'read' }))
				: told.evolve({
						dismissed: (dismissed) => dismissed.filter((id) => id !== invite.notificationId),
					})
		},
	},
	view: (h, model) => {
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
			shown.map((invite) => {
				const { notificationId, name, inviter, avatar } = invite
				const drawn = drawnIcon(h, invite.iconConfig, name)
				return PopupNotification(h)
					.key(notificationId)
					.children(
						InstanceInviteToast(h, {
							key: notificationId,
							intl: h.reads.intl,
							inviter: inviter === null ? null : { name: inviter.name, avatarUrl: avatar },
							name,
							icon:
								drawn === undefined
									? Avatar(h, {
											key: `instance:${notificationId}`,
											props: {
												src: invite.icon,
												alt: name,
												tintBy: name,
												size: '28px',
												noShadow: true,
												raised: true,
												class: 'inline-block !rounded-lg align-middle',
											},
										})
									: h.span
											.class('inline-block size-7 overflow-hidden rounded-lg align-middle')
											.children(drawn),
							onReview: Message.ClickedReview({ invite }),
							onDecline: Message.ClickedDecline({ invite }),
							onDismiss: Message.ClickedDismiss({ notificationId }),
							onOpenInviter:
								inviter === null
									? undefined
									: Message.ClickedInviter({ username: inviter.username }),
						}),
					)
			}),
			reviewing !== null &&
				JoinShare(h, {
					key: reviewing.notificationId,
					props: {
						source: pendingSource(reviewing),
						...(reviewing.inviter === null
							? {}
							: { inviter: { name: reviewing.inviter.name, avatar: reviewing.avatar } }),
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
