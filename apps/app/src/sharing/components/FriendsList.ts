import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { SearchUser } from '@amberite/contracts/backend'
import type { Friend } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ServerInviteFriendsIllustration from '@modrinth/assets/illustrations/server-invite-friends.png?url'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UserMinusIcon from '@modrinth/assets/icons/user-minus.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema, type View } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'
import { PreviewCard } from 'effect/ui/kit'

import { SignInRequiredModal } from '../../account/components/SignInRequiredModal.ts'
import { cardBatch, sections } from '../friends.ts'
import { AddFriendsRow, SendFriendRequests } from './AddFriendsRow.ts'
import { FriendCard, friendStatus, profileHref } from './FriendCard.ts'
import { friendMessages, friendsNotChanged } from './friend-messages.ts'

const messages = defineMessages({
	heading: { id: 'friends.heading', defaultMessage: 'Friends' },
	add: { id: 'button.add', defaultMessage: 'Add' },
	addFriend: { id: 'friends.action.add-friend', defaultMessage: 'Add a friend' },
	searchFriends: {
		id: 'friends.search-friends-placeholder',
		defaultMessage: 'Search friends...',
	},
	noFriendsMatch: {
		id: 'friends.no-friends-match',
		defaultMessage: "No friends matching ''{query}''",
	},
	requests: { id: 'friends.heading.requests', defaultMessage: 'Requests' },
	active: { id: 'friends.heading.active', defaultMessage: 'Playing' },
	online: { id: 'friends.heading.online', defaultMessage: 'Online' },
	offline: { id: 'friends.heading.offline', defaultMessage: 'Offline' },
	pending: { id: 'friends.heading.pending', defaultMessage: 'Sent' },
	emptyTitle: { id: 'friends.empty.title', defaultMessage: 'Play with friends' },
	friendsSignedOut: {
		id: 'friends.signed-out',
		defaultMessage: 'Sign in to add friends and see what they are playing.',
	},
	friendsEmpty: {
		id: 'friends.empty',
		defaultMessage: 'Add friends to see what they are playing and join them.',
	},
	signIn: { id: 'friends.action.sign-in', defaultMessage: 'Sign in' },
	disconnected: {
		id: 'friends.disconnected',
		defaultMessage: 'Cannot reach friends right now. Amberite keeps trying.',
	},
	friendActionsLabel: { id: 'friends.friend.actions.label', defaultMessage: 'Friend actions' },
})

const Section = Schema.Literals(['requests', 'active', 'online', 'offline', 'pending'])
type Section = typeof Section.Type
const SECTIONS = Section.literals

/** The sections whose closing the settings keep. Requests start open each time. */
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
	ToggledAdding: {},
	PickedPeople: { users: Schema.Array(SearchUser) },
	ToggledMenu: { userId: Schema.String, open: Schema.Boolean },
	ToggledSection: { section: Section, open: Schema.Boolean },
	OpenedCard: { userId: Schema.String },
	ClosedCard: {},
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

const CARD_OPEN_DELAY = 400
const CARD_CLOSE_DELAY = 200
const TRIGGER_PREFIX = 'friend-'

/**
 * The account's friends in the sidebar: requests to answer, who is playing, online and offline,
 * and requests sent. A search narrows them, a row's hover shows the friend's card, and "Add" finds
 * people to send requests to.
 */
export const FriendsListNoDeps = Html.component({
	name: 'FriendsList',
	model: Schema.Struct({
		search: Schema.String,
		adding: Schema.Boolean,
		menu: Schema.NullOr(Schema.String),
		/** Kept after it closes, so the card fades out with its content. */
		card: Schema.NullOr(Schema.String),
		cardOpen: Schema.Boolean,
		signingIn: Schema.Boolean,
		requestsOpen: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
	},
}).make({
	init: () => ({
		search: '',
		adding: false,
		menu: null,
		card: null,
		cardOpen: false,
		signingIn: false,
		requestsOpen: true,
	}),
	update: {
		UpdatedSearch: ($, { search }) => $.evolve({ search }),
		ToggledAdding: ($) => $.evolve({ adding: !$.model.adding }),
		PickedPeople: ($, { users }) =>
			$.evolve({ adding: false }).run(
				SendFriendRequests.make({ users }).pipe(
					Command.map((failures) =>
						failures.length === 0
							? Message.Acted()
							: Message.FailedAction({ reason: failures.join('\n') }),
					),
				),
			),
		ToggledMenu: ($, { userId, open }) =>
			$.evolve({
				menu: open ? userId : $.model.menu === userId ? null : $.model.menu,
				cardOpen: $.model.cardOpen && !open,
			}),
		ToggledSection: ($, { section, open }) =>
			isKept(section)
				? $.run(SetSectionClosed.make({ section, closed: !open }))
				: $.evolve({ requestsOpen: open }),
		// The row under an open menu keeps the pointer, so its card would cover the menu.
		OpenedCard: ($, { userId }) =>
			$.model.menu === null ? $.evolve({ card: userId, cardOpen: true }) : $.model,
		ClosedCard: ($) => $.evolve({ cardOpen: false }),
		PickedAction: ($, { action, userId }) =>
			$.evolve({ menu: null, cardOpen: false }).run(ActOnFriend.make({ action, userId })),
		ClickedSignIn: ($) => $.evolve({ signingIn: true }),
		ClosedSignIn: ($) => $.evolve({ signingIn: false }),
		FailedAction: ($, { reason }) => $.send(Notifications, friendsNotChanged($.reads.intl, reason)),
		Acted: ($) => $.model,
		Saved: ($) => $.model,
	},
	subscriptions: ({ model }) =>
		model.cardOpen
			? [HtmlSubscription.onWindow('scroll', Message.ClosedCard(), { capture: true })]
			: [],
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage

		const header = (action: View.Content<typeof Message.Type> | false) =>
			h.div
				.class('mb-2 flex h-6 items-center gap-2')
				.children(
					h.h3
						.class('m-0 min-w-0 flex-1 truncate text-base font-semibold text-contrast')
						.children(t(messages.heading)),
					action,
				)

		const skeleton = () =>
			h.div.children(
				header(false),
				h.div.class('flex flex-col gap-2').children(
					[1, 2, 3, 4, 5].map((n) =>
						h.div
							.key(String(n))
							.class('flex items-center gap-2.5 py-1')
							.children(
								h.div.class('size-7 shrink-0 rounded-full bg-button-bg'),
								h.div
									.class('flex w-full flex-col gap-1.5')
									.children(
										h.div.class('h-3 w-1/2 rounded-full bg-button-bg'),
										h.div.class('h-2.5 w-3/4 rounded-full bg-button-bg'),
									),
							),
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
					signedIn
						? !model.adding &&
								Button(h, {})
									.class('w-full')
									.on('click', Message.ToggledAdding())
									.children(UserPlusIcon(h), t(messages.addFriend))
						: Button(h, {})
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

		const settings = AsyncResult.isSuccess(h.queries.settings) ? h.queries.settings.value : null
		const isSearching = model.search.trim() !== ''
		// A section's first look comes from the settings, so the list waits for them.
		if (settings === null) return skeleton()
		return AsyncResult.match(h.queries.friends, {
			onInitial: skeleton,
			onFailure: skeleton,
			onSuccess: ({ value }) => {
				const { friends } = value
				const signedIn = value.userId !== null
				const hasFriends = friends.length > 0
				// The first read after signing in comes once the socket opens.
				if (signedIn && value.connection === 'connecting' && !hasFriends) return skeleton()
				const grouped = sections(friends, model.search)
				const noMatch = isSearching && SECTIONS.every((id) => grouped[id].length === 0)
				const carded = friends.find((friend) => friend.userId === model.card)

				return PreviewCard(h, {
					props: {
						open: model.cardOpen && carded !== undefined,
						triggerId: model.card === null ? null : `${TRIGGER_PREFIX}${model.card}`,
						side: 'left',
						sideOffset: 8,
						collisionPadding: 8,
					},
					onEmit: {
						// Modrinth's opens for the pointer only: Tab cannot reach into it.
						RequestedOpen: ({ triggerId, reason }) =>
							triggerId === null || reason !== 'trigger-hover'
								? undefined
								: Message.OpenedCard({ userId: triggerId.slice(TRIGGER_PREFIX.length) }),
						RequestedClose: () => Message.ClosedCard(),
						Settled: () => undefined,
					},
					view: (card) => {
						const row = (friend: Friend) => {
							const { userId, username, accepted, incoming } = friend
							const online = friend.presence !== null
							const waiting = !accepted && incoming
							const accept = Message.PickedAction({ action: 'add', userId })
							const remove = Message.PickedAction({ action: 'remove', userId })
							const options: ReadonlyArray<ActionMenuOption<typeof Message.Type>> = [
								{
									id: 'view-profile',
									label: t(friendMessages.viewProfile),
									icon: UserIcon,
									href: profileHref(username),
								},
								...(waiting
									? [
											{
												id: 'accept',
												label: t(friendMessages.accept),
												icon: CheckIcon,
												onPick: accept,
											},
											{
												id: 'ignore',
												label: t(friendMessages.ignore),
												icon: XIcon,
												onPick: remove,
											},
										]
									: [
											accepted
												? {
														id: 'remove',
														label: t(friendMessages.removeFriend),
														icon: UserMinusIcon,
														danger: true,
														onPick: remove,
													}
												: {
														id: 'cancel',
														label: t(friendMessages.cancelRequest),
														icon: XIcon,
														onPick: remove,
													},
										]),
							]
							const action = (
								label: string,
								icon: Icon,
								message: typeof Message.Type,
								color?: 'brand',
							) =>
								Tooltip(h, {
									key: `${userId}:${label}`,
									text: label,
									trigger: IconButton(h, { label, type: 'quiet', size: 'xs', color })
										.on('click', message)
										.children(icon(h)),
								})
							const cardOpen = model.cardOpen && model.card === userId
							return ActionMenu(h, {
								key: userId,
								label: t(messages.friendActionsLabel),
								open: model.menu === userId,
								onOpenChange: (open) => Message.ToggledMenu({ userId, open }),
								options,
								align: 'start',
								view: (triggers) =>
									triggers
										.context(
											h.div.class(
												'flex items-center gap-2.5 px-4 py-1 transition-colors duration-100 select-none hover:bg-surface-4',
												(cardOpen || model.menu === userId) && 'bg-surface-4',
											),
										)
										.children(
											card
												.trigger({
													element: h.a.key('profile').id(`${TRIGGER_PREFIX}${userId}`),
													delay: model.cardOpen ? 0 : CARD_OPEN_DELAY,
													closeDelay: CARD_CLOSE_DELAY,
												})
												.attr('href', profileHref(username))
												.class('flex min-w-0 flex-1 items-center gap-2.5 text-inherit no-underline')
												.on('click', Message.ClosedCard())
												.children(
													UserAvatar(h, {
														key: userId,
														src: friend.avatarUrl,
														size: '28px',
														badge: online,
														grayscale: !online && accepted,
													}).class(!online && !waiting && 'opacity-60'),
													h.span
														.class('flex min-w-0 flex-col')
														.children(
															h.span
																.class(
																	'truncate text-sm font-medium',
																	online || waiting ? 'text-contrast' : 'text-secondary',
																)
																.children(username),
															h.span
																.class('block truncate text-xs text-secondary')
																.children(friendStatus(h, intl, friend)),
														),
												),
											!accepted &&
												h.div
													.class('-mr-1 flex shrink-0 items-center')
													.children(
														waiting
															? [
																	action(t(friendMessages.accept), CheckIcon, accept, 'brand'),
																	action(t(friendMessages.ignore), XIcon, remove),
																]
															: action(t(friendMessages.cancelRequest), XIcon, remove),
													),
										),
							})
						}

						const section = (id: Section, friends: ReadonlyArray<Friend>) => {
							if (friends.length === 0) return false
							const open = isKept(id) ? settings?.[KEPT[id]] !== true : model.requestsOpen
							return Accordion(h, {
								key: id,
								props: {
									openByDefault: open,
									forceOpen: isSearching,
									overflowVisible: true,
									hasButton: true,
									buttonClass: [
										'-mx-1 flex h-7 items-center gap-1 rounded border-0 bg-transparent px-1 text-sm font-semibold text-secondary transition-colors',
										isSearching ? '' : 'cursor-pointer hover:text-contrast',
									].join(' '),
								},
								onEmit: {
									OnOpen: () => Message.ToggledSection({ section: id, open: true }),
									OnClose: () => Message.ToggledSection({ section: id, open: false }),
								},
								slots: {
									button: h.span.class('flex items-center gap-1').children(
										ChevronRightIcon(h)
											.class(
												'size-4 shrink-0 transition-transform duration-150',
												(open || isSearching) && 'rotate-90',
											)
											.attr('aria-hidden', 'true'),
										t(messages[id]),
										h.span
											.class('font-medium tabular-nums opacity-70')
											.children(`– ${friends.length}`),
									),
									body: ScrollFade(h, {
										key: `${id}-rows`,
										maxHeight: '14.625rem',
										class: '-mx-4',
										content: h.div.children(friends.map(row)),
									}),
								},
							})
						}

						return h.div.children(
							header(
								signedIn &&
									(hasFriends || model.adding) &&
									Tooltip(h, {
										key: 'add',
										text: model.adding ? undefined : t(messages.addFriend),
										trigger: Button(h, { type: 'quiet', size: 'xs' })
											.class('-mr-1.5')
											.attr('aria-expanded', model.adding ? 'true' : 'false')
											.on('click', Message.ToggledAdding())
											.children(
												model.adding ? XIcon(h) : UserPlusIcon(h),
												model.adding ? t(commonMessages.cancelButton) : t(messages.add),
											),
									}),
							),
							signedIn &&
								Collapsible(h, {
									key: 'adding',
									props: {
										collapsed: !model.adding,
										durationMs: 200,
										fade: true,
										overflowVisible: true,
										unmountFolded: true,
										class: 'pb-2',
									},
									slots: {
										body: AddFriendsRow(h, {
											props: { large: false },
											onEmit: { Send: ({ users }) => Message.PickedPeople({ users }) },
										}),
									},
								}),
							h.div.class('flex flex-col gap-2').children(
								signedIn &&
									value.connection === 'offline' &&
									h.p
										.attr('role', 'status')
										.class('m-0 text-sm text-secondary')
										.children(t(messages.disconnected)),
								...(signedIn && hasFriends
									? [
											Input(h, {
												key: 'search',
												value: model.search,
												onInput: (search) =>
													Message.UpdatedSearch({ search: String(search ?? '') }),
												placeholder: t(messages.searchFriends),
												icon: SearchIcon,
												type: 'text',
												size: 'small',
												appearance: 'transparent',
												clearable: true,
												wrapperClass: '!border-surface-5',
												input: (input) =>
													input.on('keyup', ({ key }) =>
														key === 'Escape' ? Message.UpdatedSearch({ search: '' }) : undefined,
													),
											}),
											...SECTIONS.map((id) => section(id, grouped[id])),
											noMatch &&
												h.p
													.class('m-0 text-sm text-secondary')
													.children(t(messages.noFriendsMatch, { query: model.search })),
										]
									: [empty(signedIn)]),
							),
							carded !== undefined &&
								card.portal(h.div)?.children(
									card.positioner(h.div).children(
										card
											.popup(
												h.div.class(
													'tooltip-popup relative w-72 rounded-xl border border-solid border-surface-5 bg-surface-3 text-base card-shadow outline-none',
												),
											)
											.children(
												FriendCard(h, {
													key: carded.userId,
													props: { friend: carded, batch: cardBatch(friends, carded.userId) },
													onEmit: {
														Accepted: () =>
															Message.PickedAction({ action: 'add', userId: carded.userId }),
														Removed: () =>
															Message.PickedAction({ action: 'remove', userId: carded.userId }),
														OpenedProfile: () => Message.ClosedCard(),
													},
												}),
												card.arrow(
													h.div.class(
														'tooltip-arrow size-2 border-0 border-b border-r border-solid border-surface-5 bg-surface-3',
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
	},
})

export const FriendsList = FriendsListNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchFriends.layer,
			WatchClientSettings.layer,
			ActOnFriend.layer,
			SendFriendRequests.layer,
			SetSectionClosed.layer,
		),
	),
)
