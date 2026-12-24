import { Desktop } from '@amberite/client-runtime/desktop'
import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { SearchUser } from '@amberite/contracts/backend'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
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

import { minecraftNameOf, nameOf } from '@amberite/ui/utils/names'
import { peopleToAdd } from '../friends.ts'

const messages = defineMessages({
	placeholder: {
		id: 'friends.add-friend.inline.minecraft-placeholder',
		defaultMessage: 'Minecraft username',
	},
	noResults: { id: 'friends.add-friend.inline.no-results', defaultMessage: 'No users found' },
	searching: { id: 'label.searching', defaultMessage: 'Searching...' },
	removeUser: {
		id: 'friends.add-friend.inline.remove-user',
		defaultMessage: 'Remove {username}',
	},
	sendShort: { id: 'friends.add-friend.inline.send-short', defaultMessage: 'Send' },
	send: {
		id: 'friends.add-friend.inline.send',
		defaultMessage: 'Send friend {count, plural, one {request} other {requests}}',
	},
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
const MIN_SEARCH = 2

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
	props: Schema.Struct({ large: Schema.Boolean }),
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
		const { large } = h.props
		const { picked } = model
		const people = h.queries.people
		const found =
			AsyncResult.isSuccess(people) && AsyncResult.isSuccess(h.queries.friends)
				? peopleToAdd(h.queries.friends.value, people.value, model.query, picked)
				: []
		const searching = people.waiting || AsyncResult.isInitial(people)
		const sendLabel = t(messages.send, { count: picked.length })

		return h.div
			.class('flex flex-col', large ? 'gap-2' : 'gap-1.5')
			.onMount(FocusSearch({}))
			.children(
				h.div.class('flex items-center', large ? 'gap-2' : 'gap-1.5').children(
					Combobox(h, {
						key: 'search',
						props: {
							open: model.open,
							value: null,
							inputValue: model.query,
							items: found.map((user) => ({ value: user.id, label: nameOf(user) })),
							filter: 'none',
							autoHighlight: true,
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
										size: large ? 'standard' : 'small',
										appearance: large ? 'surface' : 'transparent',
										wrapperClass: large ? 'w-full' : 'w-full !border-surface-5',
										// A dialog around it looks for this once it opens.
										input: (input) =>
											combobox.input(input).attr('autofocus', large ? '' : undefined),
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
														'floating-menu flex max-h-72 flex-col overflow-y-auto rounded-[14px] bg-surface-3 shadow-lg ring-1 ring-surface-5',
													)
													.style({ width: 'var(--anchor-width)' }),
											)
											.children(
												combobox
													.empty(h.div.class('p-4 text-center text-sm text-secondary empty:hidden'))
													.children(t(searching ? messages.searching : messages.noResults)),
												combobox.list(h.div.class('flex flex-col p-2 empty:hidden')).children(
													combobox.items.map((item) => {
														const user = found.find(({ id }) => id === item.value)
														const minecraftName = user === undefined ? null : minecraftNameOf(user)
														return combobox
															.item({ element: h.div.key(String(item.value)), value: item.value })
															.class(
																'flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-1.5 text-left text-contrast data-[highlighted]:bg-surface-4',
															)
															.children(
																Avatar(h, {
																	key: `found-${item.value}`,
																	props: {
																		src: user?.avatarUrl ?? null,
																		size: large ? '2rem' : '1.5rem',
																		circle: true,
																		noShadow: true,
																	},
																}),
																h.span
																	.class(
																		'min-w-0 truncate font-semibold text-contrast',
																		large ? 'text-base' : 'text-sm',
																	)
																	.children(item.label),
																minecraftName !== null &&
																	h.span
																		.class('min-w-0 truncate text-sm text-secondary')
																		.children(minecraftName),
															)
													}),
												),
											),
									),
							),
					}),
					large
						? Button(h, { type: 'colored', color: 'brand', disabled: picked.length === 0 })
								.on('click', Message.ClickedSend())
								.children(SendIcon(h), t(messages.sendShort))
						: Tooltip(h, {
								key: 'send',
								text: sendLabel,
								trigger: IconButton(h, {
									label: sendLabel,
									type: 'colored',
									color: 'brand',
									size: 'sm',
									disabled: picked.length === 0,
								})
									.on('click', Message.ClickedSend())
									.children(SendIcon(h)),
							}),
				),
				picked.length > 0 &&
					h.ul.class('m-0 flex list-none flex-wrap p-0', large ? 'gap-2' : 'gap-1.5').children(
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
											'group inline-flex max-w-full cursor-pointer items-center rounded-full border border-solid border-surface-5 bg-surface-4 font-semibold text-contrast transition-colors duration-150 hover:bg-surface-5',
											large
												? 'h-9 gap-2 pr-2.5 pl-1.5 text-base'
												: 'h-7 gap-1.5 pr-1.5 pl-1 text-sm',
										)
										.on('click', Message.ClickedUser({ userId: user.id }))
										.children(
											Avatar(h, {
												key: `picked-${user.id}`,
												props: {
													src: user.avatarUrl,
													size: large ? '1.5rem' : '1.25rem',
													circle: true,
													noShadow: true,
												},
											}),
											h.span.class('min-w-0 truncate').children(nameOf(user)),
											XIcon(h)
												.class(
													'shrink-0 text-secondary transition-colors duration-150 group-hover:text-contrast',
													large ? 'size-5' : 'size-4',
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
