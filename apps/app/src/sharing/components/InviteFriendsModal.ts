import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ShareMember, ShareMembers } from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import { SharedInstanceInviteLink } from '@amberite/contracts/engine'
import {
	type InviteFriend,
	InvitePlayersModal,
} from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { nameOf } from '@amberite/ui/utils/names'
import { CreateInviteLink, SHARE_MEMBER_LIMIT } from '../invite-links.ts'
import { inviteUrl } from '../invite-url.ts'
import { ShareFailed, shareFailedNotification, shareFailedText } from '../share-errors.ts'
import { SendFriendRequests } from './AddFriendsRow.ts'
import { friendsNotChanged } from './friend-messages.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	header: { id: 'app.instance.share.invite-modal.heading', defaultMessage: 'Share {name}' },
	userLimitReached: {
		id: 'app.instance.share.invite-modal.user-limit-reached',
		defaultMessage: 'This instance has reached the {limit}-user limit.',
	},
	inviteFailedTitle: {
		id: 'instance.shared-instance.invite-failed.title',
		defaultMessage: 'Invite not sent',
	},
	inviteFailedText: {
		id: 'instance.shared-instance.invite-failed.text',
		defaultMessage: '{username} could not be invited. They may not accept invites from you.',
	},
	updateLinkFailed: {
		id: 'sharing.invite-players-modal.update-invite-link-failed-title',
		defaultMessage: 'Failed to update invite link',
	},
})

const Message = UiSchema.TaggedEnum({
	/** `online` comes first: the order friends are first shown in, which then stays. */
	SawFriends: { userIds: Schema.Array(Schema.String) },
	Searched: { query: Schema.String },
	Invited: { user: SearchUser, befriend: Schema.Boolean },
	Cancelled: { userId: Schema.String, othersPending: Schema.Boolean },
	CancelledLast: { member: ShareMember },
	Acted: {},
	Failed: { error: ShareFailed },
	FailedInvite: { username: Schema.String, error: ShareFailed },
	SentRequest: { failures: Schema.Array(Schema.String) },
	ToggledLinkEditor: { open: Schema.Boolean },
	SavedLink: { maxAgeSeconds: Schema.Number, maxUses: Schema.Number },
	MadeLink: { link: SharedInstanceInviteLink },
	FailedLink: { error: ShareFailed },
	Hid: {},
})

export const InviteFriendsModalEvents = UiSchema.TaggedEnum({
	ChangedLink: { link: SharedInstanceInviteLink },
	/** Cancelling this invite would end the sharing, so the parent asks first. */
	CancelledLast: { member: ShareMember },
	Closed: {},
})

/**
 * Invites friends, or anyone by name, to an instance the user shares, and shows the link made for
 * it. The parent draws it while it is wanted and drops it on `Closed`.
 */
export const InviteFriendsModalNoDeps = Html.component({
	name: 'InviteFriendsModal',
	props: Schema.Struct({
		instanceId: Schema.String,
		name: Schema.String,
		link: SharedInstanceInviteLink,
		/** Whether an invite link still works, which keeps the share without anyone invited. */
		linkWorks: Schema.Boolean,
	}),
	model: Schema.Struct({
		order: Schema.Array(Schema.String),
		query: Schema.String,
		editingLink: Schema.Boolean,
	}),
	message: Message,
	events: InviteFriendsModalEvents,
	reads: { intl: I18n },
	queries: {
		friends: {
			query: WatchFriends,
			args: () => ({}),
			onChange: (result) =>
				AsyncResult.isSuccess(result)
					? Message.SawFriends({
							userIds: result.value.friends
								.filter((friend) => friend.accepted)
								.toSorted((a, b) => Number(b.presence !== null) - Number(a.presence !== null))
								.map((friend) => friend.userId),
						})
					: undefined,
		},
		members: { query: ShareMembers, args: ({ props }) => ({ instanceId: props.instanceId }) },
		people: {
			query: SearchUsers,
			debounce: '250 millis',
			args: ({ model }) => (model.query === '' ? undefined : { query: model.query }),
		},
	},
}).make({
	init: () => ({ order: [], query: '', editingLink: false }),
	update: {
		SawFriends: ($, { userIds }) =>
			$.evolve({
				order: [...$.model.order, ...userIds.filter((id) => !$.model.order.includes(id))],
			}),
		Searched: ($, { query }) => $.evolve({ query }),
		Invited: ($, { user, befriend }) => {
			const invited = $.evolve({ query: '' }).run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'Invite', user },
				}).pipe(
					Command.match({
						onSuccess: () => Message.Acted(),
						onFailure: (error) => Message.FailedInvite({ username: nameOf(user), error }),
					}),
				),
			)
			return befriend
				? invited.run(
						SendFriendRequests.make({ users: [user] }).pipe(
							Command.map((failures) => Message.SentRequest({ failures })),
						),
					)
				: invited
		},
		Cancelled: ($, { userId, othersPending }) =>
			$.run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'Remove', userId, othersPending },
				}).pipe(
					Command.match({
						onSuccess: () => Message.Acted(),
						onFailure: (error) => Message.Failed({ error }),
					}),
				),
			),
		CancelledLast: ($, { member }) => $.emit(InviteFriendsModalEvents.CancelledLast({ member })),
		Acted: ($) => $.model,
		Failed: ($, { error }) =>
			$.send(Notifications, shareFailedNotification($.reads.intl, error, true)),
		FailedInvite: ($, { username, error }) =>
			$.send(
				Notifications,
				error.kind === 'other'
					? NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.inviteFailedTitle),
								text: $.reads.intl.formatMessage(messages.inviteFailedText, { username }),
								type: 'error',
							},
						})
					: shareFailedNotification($.reads.intl, error, true),
			),
		SentRequest: ($, { failures }) =>
			failures.length === 0
				? $.model
				: $.send(Notifications, friendsNotChanged($.reads.intl, failures.join('\n'))),
		ToggledLinkEditor: ($, { open }) => $.evolve({ editingLink: open }),
		SavedLink: ($, { maxAgeSeconds, maxUses }) =>
			$.run(
				CreateInviteLink.make({
					instanceId: $.props.instanceId,
					maxAgeSeconds,
					maxUses,
					replaces: $.props.link.inviteId,
				}).pipe(
					Command.match({
						onSuccess: (link) => Message.MadeLink({ link }),
						onFailure: (error) => Message.FailedLink({ error }),
					}),
				),
			),
		MadeLink: ($, { link }) =>
			$.evolve({ editingLink: false }).emit(InviteFriendsModalEvents.ChangedLink({ link })),
		// The new link is made before the old one goes, so a failure keeps the old one.
		FailedLink: ($, { error }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.updateLinkFailed),
						text: shareFailedText($.reads.intl, error, true).text,
						type: 'error',
					},
				}),
			),
		Hid: ($) => $.emit(InviteFriendsModalEvents.Closed()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { link, linkWorks, name } = h.props
		const { people } = h.queries
		const { userId, friends } = AsyncResult.isSuccess(h.queries.friends)
			? h.queries.friends.value
			: { userId: null, friends: [] }
		const members = AsyncResult.isSuccess(h.queries.members)
			? h.queries.members.value.filter((member) => member.id !== userId)
			: []
		const left = Math.max(0, SHARE_MEMBER_LIMIT - members.length)
		const candidates = model.order.flatMap((id): ReadonlyArray<InviteFriend> => {
			const friend = friends.find((each) => each.accepted && each.userId === id)
			if (friend === undefined) return []
			const member = members.find((each) => each.id === id)
			return [
				{
					id,
					username: friend.username,
					displayName: friend.displayName,
					avatarUrl: friend.avatarUrl,
					online: friend.presence !== null,
					status:
						member === undefined ? 'available' : member.joinedAt === null ? 'pending' : 'added',
				},
			]
		})
		const known = new Set([
			userId,
			...candidates.map((each) => each.id),
			...members.map((each) => each.id),
		])
		const found =
			AsyncResult.isSuccess(people) && !people.waiting
				? people.value.filter((user) => !known.has(user.id))
				: null
		// Only the first person's invite, or the last one's removal, holds up the rest.
		const settling = members.length <= 1 && h.isRunning(ShareAction)
		return InvitePlayersModal(h, {
			key: 'invite',
			props: {
				open: true,
				header: t(messages.header, { name }),
				friends: candidates,
				found,
				searchFailed: AsyncResult.isFailure(people) && !people.waiting,
				canInvite: left > 0 && !settling && !h.isRunning(CreateInviteLink),
				inviteDisabledMessage:
					left > 0 ? undefined : t(messages.userLimitReached, { limit: SHARE_MEMBER_LIMIT }),
				link: {
					url: inviteUrl(link.inviteId),
					expiresAt: DateTime.toEpochMillis(link.expiresAt),
					maxUses: link.maxUses,
				},
				linkMaxUsesLimit: left,
				editingLink: model.editingLink,
				savingLink: h.isRunning(CreateInviteLink),
			},
			onEmit: {
				Searched: ({ query }) => Message.Searched({ query }),
				Invited: ({ user, searched }) =>
					Message.Invited({
						user,
						befriend: searched && !friends.some((friend) => friend.userId === user.id),
					}),
				Cancelled: ({ userId }) => {
					const others = members.filter((each) => each.id !== userId)
					const member = members.find((each) => each.id === userId)
					return member !== undefined && others.length === 0 && !linkWorks
						? Message.CancelledLast({ member })
						: Message.Cancelled({
								userId,
								othersPending: others.some((each) => each.joinedAt === null),
							})
				},
				ToggledLinkEditor: ({ open }) => Message.ToggledLinkEditor({ open }),
				SavedLink: ({ maxAgeSeconds, maxUses }) => Message.SavedLink({ maxAgeSeconds, maxUses }),
				Hide: () => Message.Hid(),
			},
		})
	},
})

export const InviteFriendsModal = InviteFriendsModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchFriends.layer,
			ShareMembers.layer,
			SearchUsers.layer,
			ShareAction.layer,
			SendFriendRequests.layer,
			CreateInviteLink.layer,
		),
	),
)
