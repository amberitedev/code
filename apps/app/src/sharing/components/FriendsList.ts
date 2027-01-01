import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { WatchFriends } from '@amberite/client-runtime/queries/friends'
import { SearchUser } from '@amberite/contracts/backend'
import type { Friend } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import UserMinusIcon from '@modrinth/assets/icons/user-minus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'
import { PreviewCard } from 'effect/ui/kit'

import { nameOf } from '@amberite/ui/utils/names'
import { AccountWindows, OpenedSignIn } from '../../account/windows.ts'
import { cardBatch, sections } from '../friends.ts'
import { SendFriendRequests } from './AddFriendsRow.ts'
import { FriendCard, FriendStatus } from './FriendCard.ts'
import { FriendSearch } from './FriendSearch.ts'
import { friendMessages, friendsNotChanged } from './friend-messages.ts'

const messages = defineMessages({
	requests: { id: 'friends.heading.requests', defaultMessage: 'Requests' },
	active: { id: 'friends.heading.active', defaultMessage: 'Playing' },
	online: { id: 'friends.heading.online', defaultMessage: 'Online' },
	offline: { id: 'friends.heading.offline', defaultMessage: 'Offline' },
	pending: { id: 'friends.heading.pending', defaultMessage: 'Sent' },
	signInToAddFriends: {
		id: 'friends.sign-in-to-add-friends',
		defaultMessage:
			"<link>Sign in to an Amberite account</link> to add friends and see what they're playing!",
	},
	addFriendsToShare: {
		id: 'friends.add-friends-to-share',
		defaultMessage: "<link>Add friends</link> to see what they're playing!",
	},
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
	PickedPerson: { user: SearchUser },
	FoundFriend: { userId: Schema.String },
	ToggledMenu: { userId: Schema.String, open: Schema.Boolean },
	ToggledSection: { section: Section, open: Schema.Boolean },
	OpenedCard: { userId: Schema.String },
	ClosedCard: {},
	PickedAction: { action: FriendAction, userId: Schema.String },
	ClickedSignIn: {},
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
const SEARCH_TRIGGER = 'friend-search-card'
const SEARCH_INPUT = 'friend-search'

/**
 * The account's friends in the sidebar: requests to answer, who is playing, online and offline,
 * and requests sent. A row's hover shows the friend's card, and the search box above them finds
 * friends and people to add.
 */
export const FriendsListNoDeps = Html.component({
	name: 'FriendsList',
	model: Schema.Struct({
		menu: Schema.NullOr(Schema.String),
		/** Kept after it closes, so the card fades out with its content. */
		card: Schema.NullOr(Schema.String),
		cardOpen: Schema.Boolean,
		/** The card belongs to the search box, as its friend's own row may be folded away. */
		cardAtSearch: Schema.Boolean,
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
		menu: null,
		card: null,
		cardOpen: false,
		cardAtSearch: false,
		requestsOpen: true,
	}),
	update: {
		FoundFriend: ($, { userId }) => $.evolve({ card: userId, cardOpen: true, cardAtSearch: true }),
		PickedPerson: ($, { user }) =>
			$.run(
				SendFriendRequests.make({ users: [user] }).pipe(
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
			$.model.menu === null
				? $.evolve({ card: userId, cardOpen: true, cardAtSearch: false })
				: $.model,
		ClosedCard: ($) => $.evolve({ cardOpen: false }),
		PickedAction: ($, { action, userId }) =>
			$.evolve({ menu: null, cardOpen: false }).run(ActOnFriend.make({ action, userId })),
		ClickedSignIn: ($) => $.send(AccountWindows, OpenedSignIn({ required: false })),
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

		const skeleton = () =>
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
			)

		const linkClass =
			'cursor-pointer font-semibold text-contrast underline decoration-surface-5 underline-offset-4 hover:decoration-current'
		const empty = (signedIn: boolean) =>
			h.div.class('text-sm').children(
				IntlFormatted(h, {
					intl,
					messageId: signedIn ? messages.addFriendsToShare : messages.signInToAddFriends,
					tags: {
						link: (chunks) =>
							signedIn
								? h.label.attr('for', SEARCH_INPUT).class(linkClass).children(chunks)
								: h.span
										.attrs({ role: 'button', tabindex: '0' })
										.class(linkClass)
										.on('click', Message.ClickedSignIn())
										.on(
											'keydown',
											({ key }) =>
												key === 'Enter' || key === ' ' ? Message.ClickedSignIn() : undefined,
											{ preventDefault: true },
										)
										.children(chunks),
					},
				}),
			)

		const settings = AsyncResult.isSuccess(h.queries.settings) ? h.queries.settings.value : null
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
				const disconnected = signedIn && value.connection === 'offline'
				const grouped = sections(friends)
				const carded = friends.find((friend) => friend.userId === model.card)

				return PreviewCard(h, {
					props: {
						open: model.cardOpen && carded !== undefined,
						triggerId:
							model.card === null
								? null
								: model.cardAtSearch
									? SEARCH_TRIGGER
									: `${TRIGGER_PREFIX}${model.card}`,
						side: 'left',
						sideOffset: 8,
						collisionPadding: 8,
					},
					onEmit: {
						// Modrinth's opens for the pointer only: Tab cannot reach into it.
						RequestedOpen: ({ triggerId, reason }) =>
							triggerId === null || triggerId === SEARCH_TRIGGER || reason !== 'trigger-hover'
								? undefined
								: Message.OpenedCard({ userId: triggerId.slice(TRIGGER_PREFIX.length) }),
						RequestedClose: () => Message.ClosedCard(),
						Settled: () => undefined,
					},
					view: (card) => {
						const row = (friend: Friend) => {
							const { userId, accepted, incoming } = friend
							const online = friend.presence !== null
							const waiting = !accepted && incoming
							const accept = Message.PickedAction({ action: 'add', userId })
							const remove = Message.PickedAction({ action: 'remove', userId })
							const options: ReadonlyArray<ActionMenuOption<typeof Message.Type>> = [
								...(waiting
									? [
											{
												id: 'accept',
												label: t(commonMessages.acceptButton),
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
														fillsOnHover: true,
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
							const action = (label: string, icon: Icon, message: typeof Message.Type) =>
								Tooltip(h, {
									key: `${userId}:${label}`,
									text: label,
									trigger: IconButton(h, { label, type: 'quiet', size: 'xs' })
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
								atPointer: true,
								view: (triggers) =>
									triggers
										.context(
											h.div.class(
												'flex items-center gap-2.5 px-4 py-1 transition-colors duration-100 select-none hover:bg-surface-4',
												cardOpen && 'bg-surface-4',
											),
										)
										.children(
											card
												.trigger({
													element: h.a.key('profile').id(`${TRIGGER_PREFIX}${userId}`),
													delay: model.cardOpen ? 0 : CARD_OPEN_DELAY,
													closeDelay: CARD_CLOSE_DELAY,
												})
												.attrs({ role: 'button', tabindex: '0' })
												.class(
													'no-click-animation flex min-w-0 flex-1 cursor-pointer items-center gap-2.5',
												)
												.on('click', Message.OpenedCard({ userId }))
												.on(
													'keydown',
													({ key }) =>
														key === 'Enter' || key === ' '
															? Message.OpenedCard({ userId })
															: undefined,
													{ preventDefault: true },
												)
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
																.children(nameOf(friend)),
															FriendStatus(h, { intl, friend, class: 'text-xs text-secondary' }),
														),
												),
											!accepted &&
												h.div
													.class('-mr-1 flex shrink-0 items-center')
													.children(
														waiting
															? [
																	action(t(commonMessages.acceptButton), CheckIcon, accept),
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
									overflowVisible: true,
									hasButton: true,
									buttonClass:
										'-mx-1 flex h-7 cursor-pointer items-center gap-1 rounded border-0 bg-transparent px-1 text-sm font-medium text-secondary transition-colors hover:text-contrast',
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
												open && 'rotate-90',
											)
											.attr('aria-hidden', 'true'),
										t(messages[id]),
										h.span.class('tabular-nums opacity-70').children(String(friends.length)),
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
							signedIn &&
								h.div
									.key('search')
									.class('relative mb-3')
									.children(
										card
											.trigger({ element: h.a.id(SEARCH_TRIGGER) })
											.class('pointer-events-none absolute inset-0')
											.attr('aria-hidden', 'true'),
										FriendSearch(h, {
											props: { id: SEARCH_INPUT },
											onEmit: {
												OpenFriend: ({ userId }) => Message.FoundFriend({ userId }),
												AddPerson: ({ user }) => Message.PickedPerson({ user }),
											},
										}),
									),
							h.div
								.class('flex flex-col gap-2')
								.children(
									disconnected &&
										h.p
											.attr('role', 'status')
											.class('m-0 text-sm text-secondary')
											.children(t(messages.disconnected)),
									...(signedIn && hasFriends
										? SECTIONS.map((id) => section(id, grouped[id]))
										: [!disconnected && empty(signedIn)]),
								),
							carded !== undefined &&
								card.portal(h.div)?.children(
									card.positioner(h.div).children(
										card
											.popup(
												h.div.class(
													'tooltip-popup relative w-72 rounded-xl border border-solid border-surface-5 bg-surface-3 text-sm card-shadow outline-none',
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
