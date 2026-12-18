import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import type { Friend, Person } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/effect-ui/components/base/Accordion'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { IconButton } from '@amberite/effect-ui/components/base/buttons/IconButton'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { ActionMenu } from '@amberite/effect-ui/components/floating/ActionMenu'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { UserAvatar } from '@amberite/effect-ui/components/user/UserAvatar'
import { useRelativeTime } from '@amberite/effect-ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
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
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignInRequiredModal } from '../../account/components/SignInRequiredModal.ts'
import { AppRoute } from '../../routes.ts'
import { incomingRequests, searchMatches, sections } from '../friends.ts'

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

const SEARCH_ID = 'friends-search'

/** Focuses the friends search, as the account menu's "Add a friend" does. */
export class FocusFriendSearch extends Command.Service<FocusFriendSearch>()(
	'friends/FocusFriendSearch',
	{},
) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sync(() => document.getElementById(SEARCH_ID)?.focus())),
	)
}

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

const profile = (username: string) => AppRoute.User.href({ params: { user: username } })

/**
 * The account's friends in the sidebar: who is playing, online and offline, requests in and out,
 * blocked accounts, and a search that finds friends and people to add.
 */
export const FriendsListNoDeps = Html.component({
	name: 'FriendsList',
	model: Schema.Struct({
		search: Schema.String,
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
		menu: null,
		requestsOpen: false,
		signingIn: false,
		blockedOpen: false,
	}),
	update: {
		UpdatedSearch: ($, { search }) => $.evolve({ search }),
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
				return h.div.class('flex flex-col gap-3').children(
					signedIn &&
						value.connection === 'offline' &&
						h.p
							.attr('role', 'status')
							.class('m-0 text-sm text-secondary')
							.children(t(messages.disconnected)),
					signedIn &&
						h.div.class('flex items-center gap-2').children(
							Input(h, {
								key: 'search',
								id: SEARCH_ID,
								value: model.search,
								onInput: (search) => Message.UpdatedSearch({ search: String(search ?? '') }),
								placeholder: t(messages.searchFriends),
								icon: SearchIcon,
								clearable: true,
								type: 'search',
								wrapperClass: 'min-w-0 flex-1',
							}),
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
					model.search.trim() !== ''
						? h.div.class('flex flex-col').children(
								matches.friends.map(row),
								matches.people.map((person) =>
									h.button
										.key(`person-${person.id}`)
										.attrs({
											type: 'button',
											'aria-label': `${t(messages.addFriend)}: ${person.username}`,
										})
										.class(
											'-mx-2 grid cursor-pointer grid-cols-[auto_1fr_auto] items-center gap-3 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-button-bg',
										)
										.on('click', Message.PickedAction({ action: 'add', userId: person.id }))
										.children(
											UserAvatar(h, {
												key: `person-${person.id}`,
												src: person.avatarUrl,
												size: '32px',
											}),
											h.span.class('truncate text-base text-contrast').children(person.username),
											UserPlusIcon(h).class('size-5 shrink-0 text-secondary'),
										),
								),
								matches.friends.length === 0 &&
									matches.people.length === 0 &&
									h.p
										.class('m-0 py-2 text-sm text-secondary')
										.children(t(searching ? messages.searching : messages.noMatches)),
							)
						: !signedIn || !known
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
