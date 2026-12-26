import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { SearchUser } from '@amberite/contracts/backend'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { nameOf } from '@amberite/ui/utils/names'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { peopleToAdd, sections } from '../friends.ts'
import { friendStatusText } from './FriendCard.ts'

const messages = defineMessages({
	placeholder: {
		id: 'friends.search-or-add-placeholder',
		defaultMessage: 'Search or add friends',
	},
	addFriend: {
		id: 'friends.action.add-friend-named',
		defaultMessage: 'Add {username} as a friend',
	},
	searching: { id: 'label.searching', defaultMessage: 'Searching...' },
	noMatches: { id: 'friends.search-no-matches', defaultMessage: 'No one by that name' },
	searchFailed: { id: 'friends.search-failed', defaultMessage: 'Could not search. Try again.' },
})

/** The shortest name worth asking the backend for. Friends match from the first letter. */
const MIN_SEARCH = 2

const Message = UiSchema.TaggedEnum({
	Typed: { query: Schema.String },
	ChangedOpen: { open: Schema.Boolean },
	PickedFriend: { userId: Schema.String },
	PickedPerson: { user: SearchUser },
})

export const FriendSearchEvents = UiSchema.TaggedEnum({
	OpenFriend: { userId: Schema.String },
	AddPerson: { user: SearchUser },
})

/**
 * The sidebar's one search box. Its dropdown has the friends with a matching name first, then the
 * other accounts by that name, to send a friend request to.
 */
export const FriendSearchNoDeps = Html.component({
	name: 'FriendSearch',
	/** The input's id, for a label elsewhere to focus it. */
	props: Schema.Struct({ id: Schema.String }),
	model: Schema.Struct({ query: Schema.String, open: Schema.Boolean }),
	message: Message,
	events: FriendSearchEvents,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		people: {
			query: SearchUsers,
			debounce: '250 millis',
			args: ({ model }) => {
				const query = model.query.trim()
				return query.length < MIN_SEARCH ? undefined : { query }
			},
		},
	},
}).make({
	init: () => ({ query: '', open: false }),
	update: {
		Typed: ($, { query }) => $.set({ query, open: query.trim() !== '' }),
		ChangedOpen: ($, { open }) => $.evolve({ open: open && $.model.query.trim() !== '' }),
		PickedFriend: ($, { userId }) =>
			$.set({ query: '', open: false }).emit(FriendSearchEvents.OpenFriend({ userId })),
		PickedPerson: ($, { user }) =>
			$.set({ query: '', open: false }).emit(FriendSearchEvents.AddPerson({ user })),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const query = model.query.trim()
		const known = AsyncResult.isSuccess(h.queries.friends) ? h.queries.friends.value : undefined
		const { active, online, offline, requests, pending } = sections(known?.friends ?? [], query)
		const friends = [...active, ...online, ...offline, ...requests, ...pending]
		const asked = query.length >= MIN_SEARCH
		const people =
			asked && known !== undefined && AsyncResult.isSuccess(h.queries.people)
				? peopleToAdd(known, h.queries.people.value, query, [])
				: []
		const nobody =
			h.queries.people.waiting || AsyncResult.isInitial(h.queries.people)
				? messages.searching
				: AsyncResult.isFailure(h.queries.people)
					? messages.searchFailed
					: messages.noMatches

		return Combobox(h, {
			key: 'search',
			props: {
				open: model.open && (asked || friends.length > 0),
				value: null,
				inputValue: model.query,
				items: [
					...friends.map((friend) => ({ value: friend.userId, label: nameOf(friend) })),
					...people.map((user) => ({ value: user.id, label: nameOf(user) })),
				],
				filter: 'none',
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.ChangedOpen({ open: true }),
				RequestedClose: () => Message.ChangedOpen({ open: false }),
				Picked: ({ value }) => {
					const user = people.find(({ id }) => id === value)
					if (user !== undefined) return Message.PickedPerson({ user })
					const friend = friends.find(({ userId }) => userId === value)
					return friend && Message.PickedFriend({ userId: friend.userId })
				},
				RequestedInputValue: ({ inputValue, reason }) =>
					reason === 'input-change' || reason === 'input-clear' || reason === 'clear-press'
						? Message.Typed({ query: inputValue })
						: undefined,
				Highlighted: () => undefined,
				Settled: () => undefined,
			},
			view: (combobox) => {
				const row = (id: string) =>
					combobox
						.item({ element: h.div.key(id), value: id })
						.class(
							'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left data-[highlighted]:bg-surface-4',
						)
				const name = (text: string) =>
					h.span.class('truncate text-sm font-medium text-contrast').children(text)
				return h.div.children(
					combobox.inputGroup(h.div).children(
						Input(h, {
							key: 'input',
							id: h.props.id,
							value: model.query,
							onClear: Message.Typed({ query: '' }),
							clearable: true,
							placeholder: t(messages.placeholder),
							icon: SearchIcon,
							type: 'text',
							autocomplete: 'off',
							autocorrect: 'off',
							autocapitalize: 'none',
							wrapperClass: 'w-full',
							input: combobox.input,
						}),
					),
					combobox
						.positioner(h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'))
						.children(
							combobox
								.popup(
									h.div
										.class(
											'floating-menu flex max-h-[360px] flex-col overflow-y-auto rounded-xl bg-surface-3 shadow-lg ring-1 ring-surface-5',
										)
										.style({ width: 'var(--anchor-width)' }),
								)
								.children(
									combobox
										.empty(
											h.div.class('px-3 py-2.5 text-center text-sm text-secondary empty:hidden'),
										)
										.children(t(nobody)),
									combobox.list(h.div.class('flex flex-col p-1.5 empty:hidden')).children(
										friends.map((friend) =>
											row(friend.userId).children(
												UserAvatar(h, {
													key: `friend-${friend.userId}`,
													src: friend.avatarUrl,
													size: '32px',
													badge: friend.accepted && friend.presence !== null,
												}),
												h.span
													.class('flex min-w-0 flex-1 flex-col')
													.children(
														name(nameOf(friend)),
														h.span
															.class('truncate text-xs text-secondary')
															.children(friendStatusText(intl, friend)),
													),
											),
										),
										friends.length > 0 &&
											people.length > 0 &&
											h.div
												.key('divider')
												.attr('role', 'separator')
												.class('mx-2 my-1.5 h-px shrink-0 bg-surface-5'),
										people.map((user) =>
											row(user.id)
												.attr('aria-label', t(messages.addFriend, { username: nameOf(user) }))
												.children(
													UserAvatar(h, {
														key: `person-${user.id}`,
														src: user.avatarUrl,
														size: '32px',
													}),
													h.span.class('flex min-w-0 flex-1').children(name(nameOf(user))),
													UserPlusIcon(h)
														.class('size-5 shrink-0 text-secondary')
														.attr('aria-hidden', 'true'),
												),
										),
									),
								),
						),
				)
			},
		})
	},
})

export const FriendSearch = FriendSearchNoDeps.pipe(
	Component.provide(Layer.mergeAll(WatchFriends.layer, SearchUsers.layer)),
)
