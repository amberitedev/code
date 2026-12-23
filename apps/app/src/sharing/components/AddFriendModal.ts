import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import ServerInviteFriendsIllustration from '@modrinth/assets/illustrations/server-invite-friends.png?url'
import { SearchUser } from '@amberite/contracts/backend'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AddFriendsRow, SendFriendRequests } from './AddFriendsRow.ts'
import { friendsNotChanged } from './friend-messages.ts'

const messages = defineMessages({
	header: { id: 'friends.add-friend.title', defaultMessage: 'Add a friend' },
	title: { id: 'friends.add-friend.heading', defaultMessage: 'Keep up with your friends' },
	description: {
		id: 'friends.add-friend.description',
		defaultMessage: "See when your friends are online and what they're playing.",
	},
	helper: {
		id: 'friends.add-friend.helper',
		defaultMessage:
			'Search for their Amberite username, which may be different from their Minecraft one.',
	},
})

const Message = UiSchema.TaggedEnum({
	Hid: {},
	Sent: { users: Schema.Array(SearchUser) },
	Finished: { failures: Schema.Array(Schema.String) },
})

const AddFriendModalEvents = UiSchema.TaggedEnum({ Hide: {} })

/** Finds people by name and sends them friend requests, from the account menu. */
const AddFriendModalNoDeps = Html.component({
	name: 'AddFriendModal',
	props: Schema.Struct({ open: Schema.Boolean }),
	model: Schema.Null,
	message: Message,
	events: AddFriendModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		Hid: ($) => $.emit(AddFriendModalEvents.Hide()),
		Sent: ($, { users }) =>
			$.emit(AddFriendModalEvents.Hide()).run(
				SendFriendRequests.make({ users }).pipe(
					Command.map((failures) => Message.Finished({ failures })),
				),
			),
		Finished: ($, { failures }) =>
			failures.length === 0
				? $.model
				: $.send(Notifications, friendsNotChanged($.reads.intl, failures.join('\n'))),
	},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: t(messages.header),
				width: 'min(32rem, calc(100vw - 2rem))',
				maxWidth: '32rem',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					h.img
						.attrs({ src: ServerInviteFriendsIllustration, alt: '' })
						.class('mx-auto -mt-2 h-[172px] w-[250px] object-contain'),
					h.div
						.class('flex flex-col gap-1.5')
						.children(
							h.h2.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.title)),
							h.p.class('m-0 text-base text-primary').children(t(messages.description)),
						),
					h.div.class('flex flex-col gap-2').children(
						AddFriendsRow(h, {
							props: { large: true },
							onEmit: { Send: ({ users }) => Message.Sent({ users }) },
						}),
						h.p.class('m-0 text-sm text-secondary').children(t(messages.helper)),
					),
				),
			},
		})
	},
})

export const AddFriendModal = AddFriendModalNoDeps.pipe(Component.provide(SendFriendRequests.layer))
