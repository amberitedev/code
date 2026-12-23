import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import type { Friend, Person } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import ServerInviteFriendsIllustration from '@modrinth/assets/illustrations/server-invite-friends.png?url'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import MailIcon from '@modrinth/assets/icons/mail.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { SignInRequiredModal } from '../../account/components/SignInRequiredModal.ts'
import { AppRoute } from '../../routes.ts'
import { incomingRequests, searchMatches, sections } from '../friends.ts'
import { FRIEND_SEARCH_ID } from '../friend-search.ts'

const messages = defineMessages({
	viewFriendRequests: {
		id: 'friends.action.view-friend-requests',
		defaultMessage: '{count} friend {count, plural, one {request} other {requests}}',
	},
	searchFriends: {
		id: 'friends.search-friends-placeholder',
		defaultMessage: 'Search or add friends',
	},
	pending: { id: 'friends.heading.pending', defaultMessage: 'Pending' },
	active: { id: 'friends.heading.active', defaultMessage: 'Active' },
	online: { id: 'friends.heading.online', defaultMessage: 'Online' },
	offline: { id: 'friends.heading.offline', defaultMessage: 'Offline' },
	blocked: { id: 'friends.heading.blocked', defaultMessage: 'Blocked' },
	searching: { id: 'friends.search.searching', defaultMessage: 'Searching…' },
	noMatches: { id: 'friends.search.no-matches', defaultMessage: 'No one by that name' },
	emptyTitle: { id: 'friends.empty.title', defaultMessage: 'Play with friends' },
	friendsSignedOut: {
		id: 'friends.signed-out',
		defaultMessage: 'Sign in to add friends and see what they are playing.',
	},
	friendsEmpty: {
		id: 'friends.empty',
		defaultMessage: 'Search for friends by name to see what they are playing and join them.',
	},
	signIn: { id: 'friends.action.sign-in', defaultMessage: 'Sign in' },
	disconnected: {
		id: 'friends.disconnected',
		defaultMessage: 'Cannot reach friends right now. Amberite keeps trying.',
	},
	requestsHeader: { id: 'friends.requests.header', defaultMessage: 'View friend requests' },
	noRequests: {
		id: 'friends.requests.empty',
		defaultMessage: 'You have no pending friend requests :C',
	},
	sentYouRequest: { id: 'friends.requests.incoming', defaultMessage: 'sent you a friend request' },
	accept: { id: 'friends.requests.accept', defaultMessage: 'Accept' },
	ignore: { id: 'friends.requests.ignore', defaultMessage: 'Ignore' },
	requestSent: { id: 'friends.friend.request-sent', defaultMessage: 'Friend request sent' },
	friendOnline: { id: 'friends.friend.online', defaultMessage: 'Online' },
	friendOffline: { id: 'friends.friend.offline', defaultMessage: 'Offline' },
	removeFriend: { id: 'friends.friend.remove-friend', defaultMessage: 'Remove friend' },
	cancelRequest: { id: 'friends.friend.cancel-request', defaultMessage: 'Cancel request' },
	viewProfile: { id: 'friends.friend.view-profile', defaultMessage: 'View profile' },
	block: { id: 'friends.friend.block', defaultMessage: 'Block' },
	unblock: { id: 'friends.friend.unblock', defaultMessage: 'Unblock' },
	friendActionsLabel: { id: 'friends.friend.actions.label', defaultMessage: 'Friend actions' },
	addFriend: { id: 'friends.search.add-friend', defaultMessage: 'Add friend' },
	failed: { id: 'friends.action.failed', defaultMessage: 'Could not update your friends' },
})

const Section = Schema.Literals(['active', 'online', 'offline', 'pending', 'blocked'])
type Section = typeof Section.Type

/** The sections whose closing the settings keep; the blocked list starts closed each time. */
const KEPT = {
	active: 'friendsActiveCollapsed',
	online: 'friendsOnlineCollapsed',
	offline: 'friendsOfflineCollapsed',
	pending: 'friendsPendingCollapsed',
} as const
type KeptSection = keyof typeof KEPT
const isKept = (section: Section): section is KeptSection => section in KEPT

const FriendAction = Schema.Literals(['add', 'remove', 'block', 'unblock'])

const Message = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	ChangedSearchOpen: { open: Schema.Boolean },
	/** A friend in the search's dropdown opens their profile; anyone else is sent a request. */
	PickedMatch: { userId: Schema.String },
	ToggledMenu: { userId: Schema.String, open: Schema.Boolean },
	ToggledSection: { section: Section, open: Schema.Boolean },
	OpenedRequests: {},
	ClosedRequests: {},
	PickedAction: { action: FriendAction, userId: Schema.String },
	ClickedSignIn: {},
	ClosedSignIn: {},
	FailedAction: { reason: Schema.String },
	Acted: {},
	Saved: {},
})

/** Keeps a section closed or open in the settings, read fresh so no other change is lost. */
export class SetSectionClosed extends Command.Service<SetSectionClosed>()(
	'friends/SetSectionClosed',
	{
		args: {
			section: Schema.Literals(['active', 'online', 'offline', 'pending']),
			closed: Schema.Boolean,
		},
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ section, closed }) =>
					Effect.flatMap(desktop.GetClientSettings(), (settings) =>
						desktop.SetClientSettings({ settings: { ...settings, [KEPT[section]]: closed } }),
					).pipe(
						Effect.match({
							onSuccess: () => Message.Saved(),
							onFailure: (error) => Message.FailedAction({ reason: error.message }),
						}),
					),
		),
	)
}

/** Adds, accepts, removes, blocks or unblocks an account. The list follows on its own. */
export class ActOnFriend extends Command.Service<ActOnFriend>()('friends/ActOnFriend', {
	args: { action: FriendAction, userId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => ({ action, userId }) => {
			const call = {
				add: () => desktop.AddFriend({ user: userId }),
				remove: () => desktop.RemoveFriend({ userId }),
				block: () => desktop.BlockUser({ userId }),
				unblock: () => desktop.UnblockUser({ userId }),
			}[action]
			return call().pipe(
				Effect.match({
					onSuccess: () => Message.Acted(),
					onFailure: (error) => Message.FailedAction({ reason: error.message }),
				}),
			)
		}),
	)
}

/** How a match in the search's dropdown looks. */
interface Face {
	readonly avatar: string | null
	readonly online: boolean
	readonly add: boolean
	readonly detail: string | null | undefined
}

const profile = (username: string) => AppRoute.User.href({ params: { user: username } })
const navigation = Router.navigable(AppRoute)

/**
 * The account's friends in the sidebar: who is playing, online and offline, requests in and out,
 * blocked accounts, and a search that finds friends and people to add.
 */
export const FriendsListNoDeps = Html.component({
	name: 'FriendsList',
	model: Schema.Struct({
		search: Schema.String,
		searchOpen: Schema.Boolean,
		menu: Schema.NullOr(Schema.String),
		requestsOpen: Schema.Boolean,
		signingIn: Schema.Boolean,
		blockedOpen: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		people: {
			query: SearchUsers,
			debounce: '200 millis',
			args: ({ model }) => {
				const query = model.search.trim()
				return query.length < 2 ? undefined : { query }
			},
		},
	},
}).make({
	init: () => ({
		search: '',
		searchOpen: false,
		menu: null,
		requestsOpen: false,
		signingIn: false,
		blockedOpen: false,
	}),
	update: {
		UpdatedSearch: ($, { search }) => $.evolve({ search, searchOpen: search.trim() !== '' }),
		ChangedSearchOpen: ($, { open }) =>
			$.evolve({ searchOpen: open && $.model.search.trim() !== '' }),
		PickedMatch: ($, { userId }) => {
			const friends = AsyncResult.isSuccess($.queries.friends)
				? $.queries.friends.value.friends
				: []
			const friend = friends.find((candidate) => candidate.userId === userId)
			const closed = $.evolve({ search: '', searchOpen: false })
			return friend === undefined
				? closed.run(ActOnFriend.make({ action: 'add', userId }))
				: closed.run(
						navigation.User.push({ params: { user: friend.username } }).pipe(Command.asNoop),
					)
		},
		ToggledMenu: ($, { userId, open }) =>
			$.evolve({ menu: open ? userId : $.model.menu === userId ? null : $.model.menu }),
		ToggledSection: ($, { section, open }) =>
			isKept(section)
				? $.run(SetSectionClosed.make({ section, closed: !open }))
				: $.evolve({ blockedOpen: open }),
		OpenedRequests: ($) => $.evolve({ requestsOpen: true }),
		ClosedRequests: ($) => $.evolve({ requestsOpen: false }),
		PickedAction: ($, { action, userId }) =>
			$.evolve({ menu: null, search: action === 'add' ? '' : $.model.search }).run(
				ActOnFriend.make({ action, userId }),
			),
		ClickedSignIn: ($) => $.evolve({ signingIn: true }),
		ClosedSignIn: ($) => $.evolve({ signingIn: false }),
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: failedTitle($.reads.intl),
						text: reason,
						type: 'error',
					},
				}),
			),
		Acted: ($) => $.model,
		Saved: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const ago = useRelativeTime(intl)

		const skeleton = () =>
			h.div
				.class('flex flex-col gap-3')
				.children(
					[1, 2, 3, 4].map((n) =>
						h.div
							.key(String(n))
							.class('flex items-center gap-3')
							.children(
								h.div.class('size-9 shrink-0 rounded-full bg-button-bg'),
								h.div.class('h-3 w-1/2 rounded-full bg-button-bg'),
							),
					),
				)

		const empty = (signedIn: boolean) =>
			h.div
				.class(
					'card-shadow flex flex-col items-center gap-3 rounded-xl bg-bg-raised px-4 pt-3 pb-4 text-center',
				)
				.children(
					h.img
						.attrs({ src: ServerInviteFriendsIllustration, alt: '' })
						.class('pointer-events-none h-auto w-full max-w-56 select-none'),
					h.div
						.class('flex flex-col gap-1')
						.children(
							h.span
								.class('text-base font-semibold text-contrast')
								.children(t(messages.emptyTitle)),
							h.span
								.class('text-sm text-secondary')
								.children(t(signedIn ? messages.friendsEmpty : messages.friendsSignedOut)),
						),
					!signedIn &&
						Button(h, {})
							.class('w-full')
							.on('click', Message.ClickedSignIn())
							.children(UserIcon(h), t(messages.signIn)),
					!signedIn &&
						SignInRequiredModal(h, {
							key: 'signIn',
							props: { open: model.signingIn },
							onEmit: {
								Hide: () => Message.ClosedSignIn(),
								SignedIn: () => Message.ClosedSignIn(),
							},
						}),
				)

		const row = (friend: Friend) => {
			const detail = !friend.accepted
				? { text: t(messages.requestSent), class: 'text-secondary' }
				: friend.presence?.playing != null
					? { text: friend.presence.playing, class: 'text-green' }
					: null
			const online = friend.presence !== null
			const pick = (action: typeof FriendAction.Type) =>
				Message.PickedAction({ action, userId: friend.userId })
			return ActionMenu(h, {
				key: friend.userId,
				label: t(messages.friendActionsLabel),
				open: model.menu === friend.userId,
				onOpenChange: (open) => Message.ToggledMenu({ userId: friend.userId, open }),
				options: [
					{
						id: 'view-profile',
						label: t(messages.viewProfile),
						icon: UserIcon,
						href: profile(friend.username),
					},
					friend.accepted
						? {
								id: 'remove',
								label: t(messages.removeFriend),
								icon: TrashIcon,
								danger: true,
								onPick: pick('remove'),
							}
						: {
								id: 'remove',
								label: t(messages.cancelRequest),
								icon: XIcon,
								onPick: pick('remove'),
							},
					{
						id: 'block',
						label: t(messages.block),
						icon: BanIcon,
						danger: true,
						onPick: pick('block'),
					},
				],
				view: (triggers) =>
					triggers
						.context(
							h.div.class(
								'group -mx-2 grid grid-cols-[1fr_auto] items-center gap-2 rounded-lg px-2 py-1.5 transition-colors select-none hover:bg-button-bg',
							),
						)
						.children(
							h.a
								.attr('href', profile(friend.username))
								.class(
									'grid min-w-0 grid-cols-[auto_1fr] items-center gap-3 text-inherit no-underline',
								)
								.children(
									UserAvatar(h, {
										key: friend.userId,
										src: friend.avatarUrl,
										size: '36px',
										badge: online,
										grayscale: !online && friend.accepted,
									}),
									h.div
										.class('flex min-w-0 flex-col')
										.children(
											h.span
												.class(
													'truncate text-base',
													online || !friend.accepted
														? 'font-medium text-primary'
														: 'text-secondary',
												)
												.children(friend.username),
											detail &&
												h.span.class('truncate text-sm', detail.class).children(detail.text),
										),
								),
							triggers
								.button(
									IconButton(h, {
										label: t(messages.friendActionsLabel),
										type: 'quiet',
										size: 'sm',
									}),
								)
								.class(
									'opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100',
								)
								.children(MoreVerticalIcon(h)),
						),
			})
		}

		const blockedRow = (person: Person) =>
			h.div
				.key(person.userId)
				.class('-mx-2 grid grid-cols-[1fr_auto] items-center gap-2 rounded-lg px-2 py-1.5')
				.children(
					h.div.class('grid min-w-0 grid-cols-[auto_1fr] items-center gap-3').children(
						UserAvatar(h, {
							key: person.userId,
							src: person.avatarUrl,
							size: '36px',
							grayscale: true,
						}),
						h.span.class('truncate text-base text-secondary').children(person.username),
					),
					Button(h, { size: 'sm', type: 'quiet' })
						.on('click', Message.PickedAction({ action: 'unblock', userId: person.userId }))
						.children(t(messages.unblock)),
				)

		const settings = AsyncResult.isSuccess(h.queries.settings) ? h.queries.settings.value : null
		const isClosed = (id: Section) =>
			isKept(id) ? settings?.[KEPT[id]] === true : !model.blockedOpen
		const section = (
			id: Section,
			heading: string,
			rows: ReadonlyArray<unknown>,
			children: ReadonlyArray<ReturnType<typeof blockedRow> | ReturnType<typeof row>>,
		) =>
			rows.length > 0 &&
			Accordion(h, {
				key: id,
				props: {
					openByDefault: !isClosed(id),
					overflowVisible: true,
					hasButton: true,
					buttonClass:
						'flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-secondary transition-colors hover:text-primary',
				},
				onEmit: {
					OnOpen: () => Message.ToggledSection({ section: id, open: true }),
					OnClose: () => Message.ToggledSection({ section: id, open: false }),
				},
				slots: {
					button: h.h3
						.class('m-0 flex w-full items-center gap-1.5 text-sm font-normal text-secondary')
						.children(
							heading,
							h.span.class('opacity-70').children(String(rows.length)),
							DropdownIcon(h).class(
								'ml-auto size-4 shrink-0 transition-transform duration-300',
								!isClosed(id) && 'rotate-180',
							),
						),
					body: h.div.class('flex flex-col pt-1').children(children),
				},
			})

		// A section's first look comes from the settings, so the list waits for them.
		if (settings === null) return skeleton()
		return AsyncResult.match(h.queries.friends, {
			onInitial: skeleton,
			onFailure: skeleton,
			onSuccess: ({ value }) => {
				const signedIn = value.userId !== null
				const known = value.friends.length > 0 || value.blocked.length > 0
				// The first read after signing in comes once the socket opens.
				if (signedIn && value.connection === 'connecting' && !known) return skeleton()
				const incoming = incomingRequests(value.friends)
				const people = AsyncResult.isSuccess(h.queries.people) ? h.queries.people.value : []
				const searching =
					model.search.trim().length >= 2 &&
					(!AsyncResult.isSuccess(h.queries.people) || h.queries.people.waiting)
				const matches = searchMatches(value, people, model.search, value.userId)
				const grouped = sections(value.friends)
				const requestsLabel = t(messages.viewFriendRequests, { count: incoming.length })
				const faces = new Map<string, Face>([
					...matches.friends.map((friend): [string, Face] => [
						friend.userId,
						{
							avatar: friend.avatarUrl,
							online: friend.presence !== null,
							add: false,
							detail: !friend.accepted
								? t(messages.requestSent)
								: (friend.presence?.playing ??
									t(friend.presence === null ? messages.friendOffline : messages.friendOnline)),
						},
					]),
					...matches.people.map((person): [string, Face] => [
						person.id,
						{ avatar: person.avatarUrl, online: false, add: true, detail: undefined },
					]),
				])
				// As the old App's: matches drop down under the box, friends first, then people to add.
				const searchBox = () =>
					Combobox(h, {
						key: 'search',
						props: {
							open: model.searchOpen,
							value: null,
							inputValue: model.search,
							items: [
								...matches.friends.map((friend) => ({
									value: friend.userId,
									label: friend.username,
								})),
								...matches.people.map((person) => ({ value: person.id, label: person.username })),
							],
							filter: 'none',
							autoHighlight: true,
							side: 'bottom',
							align: 'start',
							sideOffset: 8,
						},
						onEmit: {
							RequestedOpen: () => Message.ChangedSearchOpen({ open: true }),
							RequestedClose: () => Message.ChangedSearchOpen({ open: false }),
							Picked: ({ value: userId }) =>
								typeof userId === 'string' ? Message.PickedMatch({ userId }) : undefined,
							RequestedInputValue: ({ inputValue, reason }) =>
								reason === 'input-change' || reason === 'input-clear' || reason === 'clear-press'
									? Message.UpdatedSearch({ search: inputValue })
									: undefined,
							Highlighted: () => undefined,
							Settled: () => undefined,
						},
						view: (combobox) =>
							h.div.class('min-w-0 flex-1').children(
								combobox.inputGroup(h.div).children(
									Input(h, {
										key: 'search-input',
										id: FRIEND_SEARCH_ID,
										value: model.search,
										placeholder: t(messages.searchFriends),
										icon: SearchIcon,
										type: 'text',
										autocomplete: 'off',
										wrapperClass: 'w-full',
										input: (input) => combobox.input(input),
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
														'floating-menu flex max-h-72 flex-col overflow-y-auto rounded-lg border border-solid border-(--color-divider-dark) bg-surface-4 shadow-(--shadow-floating)',
													)
													.style({ width: 'var(--anchor-width)' }),
											)
											.children(
												combobox
													.empty(h.div.class('p-4 text-center text-sm text-secondary empty:hidden'))
													.children(t(searching ? messages.searching : messages.noMatches)),
												combobox.list(h.div.class('flex flex-col')).children(
													combobox.items.map((item, index) => {
														const face = faces.get(String(item.value))
														return h.div
															.key(String(item.value))
															.class('contents')
															.children(
																index === matches.friends.length &&
																	index > 0 &&
																	h.div.class('h-px bg-surface-5'),
																combobox
																	.item({ element: h.div, value: item.value })
																	.class(
																		'flex w-full cursor-pointer items-center gap-3 bg-surface-4 px-4 py-3 text-left text-contrast transition-all duration-150 data-[highlighted]:brightness-[115%]',
																	)
																	.children(
																		UserAvatar(h, {
																			key: `match-${item.value}`,
																			src: face?.avatar ?? null,
																			size: '32px',
																			badge: face?.online ?? false,
																		}),
																		h.span
																			.class('flex min-w-0 flex-1 flex-col')
																			.children(
																				h.span
																					.class('truncate text-base text-contrast')
																					.children(item.label),
																				face?.detail != null &&
																					h.span
																						.class('truncate text-sm text-secondary')
																						.children(face.detail),
																			),
																		face?.add === true &&
																			UserPlusIcon(h).class('size-5 shrink-0 text-secondary'),
																	),
															)
													}),
												),
											),
									),
							),
					})
				return h.div.class('flex flex-col gap-3').children(
					signedIn &&
						value.connection === 'offline' &&
						h.p
							.attr('role', 'status')
							.class('m-0 text-sm text-secondary')
							.children(t(messages.disconnected)),
					signedIn &&
						h.div.class('flex items-center gap-2').children(
							searchBox(),
							incoming.length > 0 &&
								IconButton(h, { label: requestsLabel, type: 'quiet' })
									.class('relative')
									.on('click', Message.OpenedRequests())
									.children(
										MailIcon(h),
										h.span
											.attr('aria-hidden', 'true')
											.class(
												'absolute top-0.5 right-0.5 flex h-3 min-w-3 items-center justify-center rounded-full bg-brand px-1 text-[8px] font-bold text-brand-inverted',
											)
											.children(String(incoming.length)),
									),
						),
					!signedIn || !known
						? empty(signedIn)
						: h.div
								.class('flex flex-col gap-3')
								.children(
									section('active', t(messages.active), grouped.active, grouped.active.map(row)),
									section('online', t(messages.online), grouped.online, grouped.online.map(row)),
									section(
										'offline',
										t(messages.offline),
										grouped.offline,
										grouped.offline.map(row),
									),
									section(
										'pending',
										t(messages.pending),
										grouped.pending,
										grouped.pending.map(row),
									),
									section(
										'blocked',
										t(messages.blocked),
										value.blocked,
										value.blocked.map(blockedRow),
									),
								),
					NewModal(h, {
						key: 'requests',
						props: { open: model.requestsOpen, header: t(messages.requestsHeader) },
						onEmit: { Hide: () => Message.ClosedRequests(), AfterHide: () => undefined },
						slots: {
							body:
								incoming.length === 0
									? h.p.children(t(messages.noRequests))
									: h.div.class('flex min-w-[40rem] flex-col gap-4').children(
											incoming.map((friend) =>
												h.div
													.key(friend.userId)
													.class('flex gap-2')
													.children(
														UserAvatar(h, {
															key: `request-${friend.userId}`,
															src: friend.avatarUrl,
															size: '2.25rem',
														}),
														h.div.class('grid w-full grid-cols-[1fr_auto] gap-4').children(
															h.div.children(
																h.p
																	.class('m-0')
																	.children(
																		h.span.class('text-contrast').children(friend.username),
																		` ${t(messages.sentYouRequest)}`,
																	),
																h.p
																	.class('m-0 text-sm text-secondary')
																	.children(ago(friend.created)),
															),
															h.div.class('flex gap-2').children(
																Button(h, { type: 'colored', color: 'brand' })
																	.on(
																		'click',
																		Message.PickedAction({ action: 'add', userId: friend.userId }),
																	)
																	.children(UserPlusIcon(h), t(messages.accept)),
																Button(h, {})
																	.on(
																		'click',
																		Message.PickedAction({
																			action: 'remove',
																			userId: friend.userId,
																		}),
																	)
																	.children(XIcon(h), t(messages.ignore)),
															),
														),
													),
											),
										),
						},
					}),
				)
			},
		})
	},
})

const failedTitle = (intl: VIntl) => intl.formatMessage(messages.failed)

export const FriendsList = FriendsListNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchFriends.layer,
			WatchClientSettings.layer,
			SearchUsers.layer,
			ActOnFriend.layer,
			SetSectionClosed.layer,
		),
	),
)
