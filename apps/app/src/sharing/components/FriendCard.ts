import { GetUsers } from '@amberite/client-runtime/queries/desktop'
import { Friend } from '@amberite/contracts/desktop'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import type { ButtonProps } from '@amberite/ui/components/base/buttons/types'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import UserMinusIcon from '@modrinth/assets/icons/user-minus.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { nameOf } from '@amberite/ui/utils/names'
import { friendMessages } from './friend-messages.ts'

const messages = defineMessages({
	friendsSince: {
		id: 'friends.profile-card.friends-since',
		defaultMessage: 'Friends since {date}',
	},
	joined: { id: 'friends.profile-card.joined', defaultMessage: 'Joined Amberite {date}' },
	label: { id: 'friends.profile-card.label', defaultMessage: "{username}'s profile" },
})

/** What a friend is up to: what they play, whether they are online, or how their request stands. */
export const friendStatusText = (intl: VIntl, { accepted, incoming, presence }: Friend) =>
	(accepted ? presence?.playing : null) ??
	intl.formatMessage(
		!accepted
			? incoming
				? friendMessages.requestReceived
				: friendMessages.requestSent
			: presence === null
				? friendMessages.offline
				: friendMessages.online,
	)

/**
 * What a friend is doing now, or where the request between them stands. Hovering shows what is cut
 * off: the instance's name, or else the whole line.
 */
export const FriendStatus = <M>(
	h: Html.H<M>,
	{
		intl,
		friend,
		class: className,
	}: { readonly intl: VIntl; readonly friend: Friend; readonly class: string },
) => {
	const playing = friend.accepted ? friend.presence?.playing : null
	const text = friendStatusText(intl, friend)
	return Tooltip(h, {
		key: 'status',
		text,
		truncated: true,
		trigger: h.a.class('no-click-animation block truncate no-underline', className).children(
			playing == null
				? text
				: IntlFormatted(h, {
						intl,
						messageId: friendMessages.playing,
						tags: { instance: () => h.span.class('text-contrast').children(playing) },
					}),
		),
	})
}

const Message = UiSchema.TaggedEnum({ ClickedAccept: {}, ClickedRemove: {} })

const FriendCardEvents = UiSchema.TaggedEnum({
	Accepted: {},
	/** Remove the friend, or ignore or cancel the request. */
	Removed: {},
})

/**
 * A friend's profile, opened from the friends list by a click or a resting pointer. `batch` holds the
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
	},
	view: (h) => {
		const { friend } = h.props
		const intl = h.reads.intl
		const t = intl.formatMessage
		const date = useFormatDateTime(intl, { dateStyle: 'medium' })
		const user = AsyncResult.isSuccess(h.queries.users)
			? h.queries.users.value.find((each) => each.id === friend.userId)
			: undefined
		const action = (
			label: string,
			icon: Icon,
			message: typeof Message.Type,
			look: Pick<ButtonProps, 'type' | 'color' | 'interaction'> = {},
		) =>
			Tooltip(h, {
				key: label,
				text: label,
				trigger: IconButton(h, { label, ...look })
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
					h.div
						.class('flex min-w-0 flex-col')
						.children(
							h.span
								.class('truncate text-lg leading-tight font-bold text-contrast')
								.children(nameOf(friend)),
							FriendStatus(h, { intl, friend, class: 'text-secondary' }),
						),
				),
				user?.bio &&
					h.p.class('m-0 mt-3 break-words whitespace-pre-line text-primary').children(user.bio),
				(friend.accepted || user !== undefined) &&
					h.div
						.class(
							'mt-3 flex flex-col gap-1.5 border-0 border-t border-solid border-surface-5 pt-3 text-secondary',
						)
						.children(
							friend.accepted &&
								row(UsersIcon, t(messages.friendsSince, { date: date(friend.created) })),
							user !== undefined &&
								row(CalendarIcon, t(messages.joined, { date: date(user.created) })),
						),
				h.div.class('mt-4 flex items-center justify-end gap-2').children(
					friend.accepted
						? action(t(friendMessages.removeFriend), UserMinusIcon, Message.ClickedRemove(), {
								type: 'quiet',
								color: 'red',
								interaction: 'filled',
							})
						: friend.incoming
							? [
									action(t(commonMessages.acceptButton), CheckIcon, Message.ClickedAccept(), {
										type: 'colored',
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
