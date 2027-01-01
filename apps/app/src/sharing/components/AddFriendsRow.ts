import { Desktop } from '@amberite/client-runtime/desktop'
import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { SearchUser } from '@amberite/contracts/backend'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import AtSignIcon from '@modrinth/assets/icons/at-sign.svg?view'
import SendIcon from '@modrinth/assets/icons/send.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { nameOf } from '@amberite/ui/utils/names'
import { peopleToAdd } from '../friends.ts'

const messages = defineMessages({
	placeholder: {
		id: 'friends.add-friend.inline.minecraft-placeholder',
		defaultMessage: 'Minecraft username',
	},
	noResults: { id: 'friends.add-friend.inline.no-results', defaultMessage: 'No users found' },
	searchFailed: { id: 'friends.search-failed', defaultMessage: 'Could not search. Try again.' },
	searching: { id: 'label.searching', defaultMessage: 'Searching...' },
	removeUser: {
		id: 'friends.add-friend.inline.remove-user',
		defaultMessage: 'Remove {username}',
	},
	sendShort: { id: 'friends.add-friend.inline.send-short', defaultMessage: 'Send' },
})

/** Sends each account a friend request, one after the other. Answers why some were not sent. */
export class SendFriendRequests extends Command.Service<SendFriendRequests>()(
	'friends/SendFriendRequests',
	{ args: { users: Schema.Array(SearchUser) }, success: Schema.Array(Schema.String) },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ users }) =>
					Effect.forEach(users, (user) =>
						desktop.AddFriend({ user: user.id }).pipe(
							Effect.match({
								onSuccess: () => [],
								onFailure: (error) => [`${nameOf(user)}: ${error.message}`],
							}),
						),
					).pipe(Effect.map((failures) => failures.flat())),
		),
	)
}

/** The shortest name worth a search. */
const MIN_SEARCH = 1

export const FocusSearch = Mount.make('FocusFriendSearch', {}, (row: HTMLElement) =>
	Effect.sync(() => {
		row.querySelector('input')?.focus()
		return Component.noop
	}),
)

const Message = UiSchema.TaggedEnum({
	Typed: { query: Schema.String },
	ChangedOpen: { open: Schema.Boolean },
	Picked: { user: SearchUser },
	ClickedUser: { userId: Schema.String },
	ClickedSend: {},
})

export const AddFriendsRowEvents = UiSchema.TaggedEnum({
	Send: { users: Schema.Array(SearchUser) },
})

/**
 * A search for accounts to befriend. Each one picked becomes a chip, and `Send` hands them all to
 * the parent, which sends the requests. It takes the focus as it appears.
 */
export const AddFriendsRowNoDeps = Html.component({
	name: 'AddFriendsRow',
	model: Schema.Struct({
		query: Schema.String,
		open: Schema.Boolean,
		picked: Schema.Array(SearchUser),
	}),
	message: Message,
	events: AddFriendsRowEvents,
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
	init: () => ({ query: '', open: false, picked: [] }),
	update: {
		Typed: ($, { query }) => $.evolve({ query, open: query.trim().length >= MIN_SEARCH }),
		ChangedOpen: ($, { open }) =>
			$.evolve({ open: open && $.model.query.trim().length >= MIN_SEARCH }),
		Picked: ($, { user }) => $.evolve({ picked: [...$.model.picked, user] }),
		ClickedUser: ($, { userId }) =>
			$.evolve({ picked: $.model.picked.filter((user) => user.id !== userId) }),
		ClickedSend: ($) =>
			$.model.picked.length === 0
				? $.model
				: $.set({ query: '', open: false, picked: [] }).emit(
						AddFriendsRowEvents.Send({ users: $.model.picked }),
					),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { picked } = model
		const people = h.queries.people
		const found =
			AsyncResult.isSuccess(people) && AsyncResult.isSuccess(h.queries.friends)
				? peopleToAdd(h.queries.friends.value, people.value, model.query, picked)
				: []
		const searching = people.waiting || AsyncResult.isInitial(people)

		return h.div
			.class('flex flex-col gap-2')
			.onMount(FocusSearch({}))
			.children(
				h.div.class('flex items-center gap-2').children(
					Combobox(h, {
						key: 'search',
						props: {
							open: model.open,
							value: null,
							inputValue: model.query,
							items: found.map((user) => ({ value: user.id, label: nameOf(user) })),
							filter: 'none',
							side: 'bottom',
							align: 'start',
							sideOffset: 8,
						},
						onEmit: {
							RequestedOpen: () => Message.ChangedOpen({ open: true }),
							// It stays open after a pick, to pick several.
							RequestedClose: ({ reason }) =>
								reason === 'item-press' ? undefined : Message.ChangedOpen({ open: false }),
							Picked: ({ value }) => {
								const user = found.find((each) => each.id === value)
								return user && Message.Picked({ user })
							},
							RequestedInputValue: ({ inputValue, reason }) =>
								reason === 'input-change' || reason === 'input-clear' || reason === 'clear-press'
									? Message.Typed({ query: inputValue })
									: undefined,
							Highlighted: () => undefined,
							Settled: () => undefined,
						},
						view: (combobox) =>
							h.div.class('min-w-0 flex-1').children(
								combobox.inputGroup(h.div).children(
									Input(h, {
										key: 'input',
										value: model.query,
										onClear: Message.Typed({ query: '' }),
										clearable: true,
										placeholder: t(messages.placeholder),
										icon: AtSignIcon,
										type: 'text',
										autocomplete: 'off',
										autocorrect: 'off',
										autocapitalize: 'none',
										wrapperClass: 'w-full',
										// A dialog around it looks for this once it opens.
										input: (input) => combobox.input(input).attr('autofocus', ''),
									}),
								),
								combobox
									.positioner(
										h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'),
									)
									.children(
										combobox
											.popup(
												h.div
													.class(
														'floating-menu flex max-h-[300px] flex-col overflow-y-auto rounded-xl bg-surface-3 shadow-lg ring-1 ring-surface-5',
													)
													.style({ width: 'var(--anchor-width)' }),
											)
											.children(
												combobox
													.empty(
														h.div.class(
															'px-3 py-2.5 text-center text-sm text-secondary empty:hidden',
														),
													)
													.children(
														t(
															searching
																? messages.searching
																: AsyncResult.isFailure(people)
																	? messages.searchFailed
																	: messages.noResults,
														),
													),
												combobox.list(h.div.class('flex flex-col p-2 empty:hidden')).children(
													combobox.items.map((item) => {
														const user = found.find(({ id }) => id === item.value)
														return combobox
															.item({ element: h.div.key(String(item.value)), value: item.value })
															.class(
																'flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-contrast data-[highlighted]:bg-surface-4',
															)
															.children(
																Avatar(h, {
																	key: `found-${item.value}`,
																	props: {
																		src: user?.avatarUrl ?? null,
																		tintBy: item.label,
																		size: '2rem',
																		circle: true,
																		noShadow: true,
																	},
																}),
																h.span
																	.class('min-w-0 truncate text-base font-semibold text-contrast')
																	.children(item.label),
															)
													}),
												),
											),
									),
							),
					}),
					Button(h, { type: 'colored', color: 'brand', disabled: picked.length === 0 })
						.on('click', Message.ClickedSend())
						.children(SendIcon(h), t(messages.sendShort)),
				),
				picked.length > 0 &&
					h.ul.class('m-0 flex list-none flex-wrap gap-2 p-0').children(
						picked.map((user) =>
							h.li
								.key(user.id)
								.class('min-w-0')
								.children(
									h.button
										.attrs({
											type: 'button',
											'aria-label': t(messages.removeUser, { username: nameOf(user) }),
										})
										.class(
											'group inline-flex max-w-full cursor-pointer items-center rounded-full border border-solid border-surface-5 bg-surface-4 h-9 gap-2 pr-2.5 pl-1.5 text-base font-semibold text-contrast transition-colors duration-150 hover:bg-surface-5',
										)
										.on('click', Message.ClickedUser({ userId: user.id }))
										.children(
											Avatar(h, {
												key: `picked-${user.id}`,
												props: {
													src: user.avatarUrl,
													tintBy: nameOf(user),
													size: '1.5rem',
													circle: true,
													noShadow: true,
												},
											}),
											h.span.class('min-w-0 truncate').children(nameOf(user)),
											XIcon(h)
												.class(
													'size-5 shrink-0 text-secondary transition-colors duration-150 group-hover:text-contrast',
												)
												.attr('aria-hidden', 'true'),
										),
								),
						),
					),
			)
	},
})

export const AddFriendsRow = AddFriendsRowNoDeps.pipe(
	Component.provide(Layer.mergeAll(WatchFriends.layer, SearchUsers.layer)),
)
