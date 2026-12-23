import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ShareMembers } from '@amberite/client-runtime/queries/sharing'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftNameOf, nameOf } from '../../account/names.ts'
import { InviteLinks } from './InviteLinks.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	header: { id: 'app.instance.share.invite-modal.heading', defaultMessage: 'Share {name}' },
	friends: { id: 'sharing.invite-modal.friends', defaultMessage: 'Friends' },
	noFriends: {
		id: 'sharing.invite-modal.no-friends',
		defaultMessage: 'Add friends from the sidebar to invite them here, or send an invite link.',
	},
	invite: { id: 'sharing.invite-modal.invite', defaultMessage: 'Invite' },
	invited: { id: 'sharing.invite-modal.invited', defaultMessage: 'Invited' },
	joined: { id: 'sharing.invite-modal.joined', defaultMessage: 'Joined' },
	createLink: { id: 'sharing.invite-modal.create-link', defaultMessage: 'Create invite link' },
})

const Message = UiSchema.TaggedEnum({
	ClickedInvite: { userId: Schema.String },
	ClickedCreateLink: {},
	Acted: {},
	FailedAction: { reason: Schema.String },
	Hid: {},
})

const InviteFriendsModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Invites friends to the instance's share, or makes a link anyone can join with. The first invite
 * shares an instance that has no share yet. The parent drops it on `Closed`.
 */
const InviteFriendsModalNoDeps = Html.component({
	name: 'InviteFriendsModal',
	props: Schema.Struct({ instanceId: Schema.String, name: Schema.String }),
	model: Schema.Struct({ closing: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
	message: Message,
	events: InviteFriendsModalEvents,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		members: { query: ShareMembers, args: ({ props }) => ({ instanceId: props.instanceId }) },
	},
}).make({
	init: () => ({ closing: false, error: null }),
	update: {
		ClickedInvite: ($, { userId }) =>
			$.evolve({ error: null }).run(
				ShareAction.make({
					instanceId: $.props.instanceId,
					change: { _tag: 'Invite', userIds: [userId] },
				}),
			),
		ClickedCreateLink: ($) =>
			$.evolve({ error: null }).run(
				ShareAction.make({ instanceId: $.props.instanceId, change: { _tag: 'CreateLink' } }),
			),
		Acted: ($) => $.model,
		FailedAction: ($, { reason }) => $.evolve({ error: reason }),
		Hid: ($) => $.evolve({ closing: true }).emit(InviteFriendsModalEvents.Closed()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const busy = h.isRunning(ShareAction)
		const friends = AsyncResult.isSuccess(h.queries.friends)
			? h.queries.friends.value.friends.filter((friend) => friend.accepted)
			: []
		const members = AsyncResult.isSuccess(h.queries.members) ? h.queries.members.value : []
		const body = h.div.class('flex flex-col gap-4').children(
			h.span.class('font-semibold text-contrast').children(t(messages.friends)),
			friends.length === 0
				? h.p.class('m-0 text-secondary').children(t(messages.noFriends))
				: ScrollFade(h, {
						key: 'friends',
						maxHeight: '25rem',
						content: h.ul.class('m-0 flex list-none flex-col gap-1 p-0').children(
							friends.map((friend) => {
								const member = members.find((each) => each.id === friend.userId)
								const minecraftName = minecraftNameOf(friend)
								return h.li
									.key(friend.userId)
									.class('flex items-center gap-3 rounded-xl px-2 py-1.5')
									.children(
										UserAvatar(h, { key: friend.userId, src: friend.avatarUrl }),
										h.div
											.class('flex min-w-0 flex-1 items-baseline gap-2')
											.children(
												h.span
													.class('min-w-0 truncate font-medium text-contrast')
													.children(nameOf(friend)),
												minecraftName !== null &&
													h.span
														.class('min-w-0 truncate text-sm text-secondary')
														.children(minecraftName),
											),
										member === undefined
											? Button(h, { size: 'sm', disabled: busy })
													.on('click', Message.ClickedInvite({ userId: friend.userId }))
													.children(UserPlusIcon(h), t(messages.invite))
											: h.span
													.class('text-sm text-secondary')
													.children(
														t(member.joinedAt !== null ? messages.joined : messages.invited),
													),
									)
							}),
						),
					}),
			model.error !== null && h.p.attr('role', 'alert').class('m-0 text-red').children(model.error),
			h.div
				.class('flex flex-col gap-3 border-t border-divider pt-4')
				.children(
					Button(h, { disabled: busy })
						.class('self-start')
						.on('click', Message.ClickedCreateLink())
						.children(LinkIcon(h), t(messages.createLink)),
					InviteLinks(h, { key: 'links', props: { instanceId: h.props.instanceId } }),
				),
		)
		return NewModal(h, {
			props: {
				open: !model.closing,
				header: t(messages.header, { name: h.props.name }),
				maxWidth: '34rem',
				width: '34rem',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: { body },
		})
	},
})

export const InviteFriendsModal = InviteFriendsModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(WatchFriends.layer, ShareMembers.layer, ShareAction.layer)),
)
