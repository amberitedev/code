import { GetUsers } from '@amberite/client-runtime/queries/desktop'
import { Friend } from '@amberite/contracts/desktop'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { IconButton, type IconButtonProps } from '@amberite/ui/components/base/buttons/IconButton'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import UserMinusIcon from '@modrinth/assets/icons/user-minus.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftNameOf, nameOf } from '@amberite/ui/utils/names'
import { AppRoute } from '../../routes.ts'
import { friendMessages } from './friend-messages.ts'

const messages = defineMessages({
	friendsSince: {
		id: 'friends.profile-card.friends-since',
		defaultMessage: 'Friends since {date}',
	},
	joined: { id: 'friends.profile-card.joined', defaultMessage: 'Joined Amberite {date}' },
	minecraftName: {
		id: 'friends.profile-card.minecraft-name',
		defaultMessage: '{name} in Minecraft',
	},
	label: { id: 'friends.profile-card.label', defaultMessage: "{username}'s profile" },
})

export const profileHref = (username: string) => AppRoute.User.href({ params: { user: username } })

/** What a friend is doing now, or where the request between them stands. */
export const friendStatus = <M>(h: Html.H<M>, intl: VIntl, friend: Friend) => {
	if (!friend.accepted)
		return intl.formatMessage(
			friend.incoming ? friendMessages.requestReceived : friendMessages.requestSent,
		)
	const playing = friend.presence?.playing
	return playing == null
		? intl.formatMessage(friend.presence === null ? friendMessages.offline : friendMessages.online)
		: IntlFormatted(h, {
				intl,
				messageId: friendMessages.playing,
				tags: { instance: () => h.span.class('text-contrast').children(playing) },
			})
}

const Message = UiSchema.TaggedEnum({ ClickedAccept: {}, ClickedRemove: {}, ClickedProfile: {} })

const FriendCardEvents = UiSchema.TaggedEnum({
	Accepted: {},
	/** Remove the friend, or ignore or cancel the request. */
	Removed: {},
	OpenedProfile: {},
})

/**
 * A friend's profile, shown while the pointer rests on them in the friends list. `batch` holds the
 * accounts whose bio and join date are read together, this one included, so moving down the list
 * asks the backend once and not once per friend.
 */
const FriendCardNoDeps = Html.component({
	name: 'FriendCard',
	props: Schema.Struct({ friend: Friend, batch: Schema.Array(Schema.String) }),
	model: Schema.Null,
	message: Message,
	events: FriendCardEvents,
	reads: { intl: I18n },
	queries: { users: { query: GetUsers, args: ({ props }) => ({ ids: props.batch }) } },
}).make({
	init: () => null,
	update: {
		ClickedAccept: ($) => $.emit(FriendCardEvents.Accepted()),
		ClickedRemove: ($) => $.emit(FriendCardEvents.Removed()),
		ClickedProfile: ($) => $.emit(FriendCardEvents.OpenedProfile()),
	},
	view: (h) => {
		const { friend } = h.props
		const intl = h.reads.intl
		const t = intl.formatMessage
		const date = useFormatDateTime(intl, { dateStyle: 'medium' })
		const minecraftName = minecraftNameOf(friend)
		const user = AsyncResult.isSuccess(h.queries.users)
			? h.queries.users.value.find((each) => each.id === friend.userId)
			: undefined
		const action = (
			label: string,
			icon: Icon,
			message: typeof Message.Type,
			look: Pick<IconButtonProps, 'color' | 'interaction'> = {},
		) =>
			Tooltip(h, {
				key: label,
				text: label,
				trigger: IconButton(h, { label, type: 'outlined', ...look })
					.on('click', message)
					.children(icon(h)),
			})
		const row = (icon: Icon, text: string) =>
			h.span
				.class('flex items-center gap-2')
				.children(icon(h).class('size-4 shrink-0').attr('aria-hidden', 'true'), text)

		return h.div
			.attrs({ role: 'dialog', 'aria-label': t(messages.label, { username: nameOf(friend) }) })
			.class('p-4')
			.children(
				h.div.class('flex items-center gap-3').children(
					UserAvatar(h, {
						key: 'avatar',
						src: friend.avatarUrl,
						size: '44px',
						badge: friend.accepted && friend.presence !== null,
					}),
					h.div.class('flex min-w-0 flex-col').children(
						h.span
							.class('truncate text-lg leading-tight font-bold text-contrast')
							.children(nameOf(friend)),
						h.span
							.class('block truncate text-secondary')
							.attr('title', friend.presence?.playing ?? undefined)
							.children(friendStatus(h, intl, friend)),
					),
				),
				user?.bio &&
					h.p.class('m-0 mt-3 break-words whitespace-pre-line text-primary').children(user.bio),
				(friend.accepted || user !== undefined || minecraftName !== null) &&
					h.div
						.class(
							'mt-3 flex flex-col gap-1.5 border-0 border-t border-solid border-surface-5 pt-3 text-secondary',
						)
						.children(
							minecraftName !== null &&
								row(BoxIcon, t(messages.minecraftName, { name: minecraftName })),
							friend.accepted &&
								row(UsersIcon, t(messages.friendsSince, { date: date(friend.created) })),
							user !== undefined &&
								row(CalendarIcon, t(messages.joined, { date: date(user.created) })),
						),
				h.div.class('mt-4 flex items-center gap-2').children(
					ButtonLink(h, { href: profileHref(friend.username), type: 'colored', color: 'brand' })
						.class('flex-1')
						.on('click', Message.ClickedProfile())
						.children(UserIcon(h), t(friendMessages.viewProfile)),
					friend.accepted
						? action(t(friendMessages.removeFriend), UserMinusIcon, Message.ClickedRemove(), {
								color: 'red',
								interaction: 'filled',
							})
						: friend.incoming
							? [
									action(t(friendMessages.accept), CheckIcon, Message.ClickedAccept(), {
										color: 'brand',
									}),
									action(t(friendMessages.ignore), XIcon, Message.ClickedRemove()),
								]
							: action(t(friendMessages.cancelRequest), XIcon, Message.ClickedRemove()),
				),
			)
	},
})

export const FriendCard = FriendCardNoDeps.pipe(Component.provide(GetUsers.layer))
