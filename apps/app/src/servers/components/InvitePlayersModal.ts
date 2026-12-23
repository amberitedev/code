import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ServerPlayerLink, ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import type { ShareMember } from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import { Server } from '@amberite/contracts/core'
import type { Friends } from '@amberite/contracts/desktop'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { AppRoute } from '../../routes.ts'
import { inviteUrl } from '../../sharing/invite-url.ts'
import { ChangePlayer, playersLeft } from '../players.ts'
import { InviteLinkEditor } from './InviteLinkEditor.ts'

const messages = defineMessages({
	header: { id: 'servers.play.invite-header', defaultMessage: 'Invite players to {name}' },
	friends: { id: 'servers.play.invite.friends', defaultMessage: 'Your friends - {count}' },
	noFriends: { id: 'servers.play.invite.no-friends', defaultMessage: 'No friends found.' },
	search: { id: 'servers.play.invite.search', defaultMessage: 'Enter Amberite username' },
	add: { id: 'servers.play.invite.add', defaultMessage: 'Add' },
	invite: { id: 'servers.play.invite.invite', defaultMessage: 'Invite' },
	added: { id: 'servers.play.invite.added', defaultMessage: 'Added' },
	searching: { id: 'servers.play.invite.searching', defaultMessage: 'Searching...' },
	noResults: { id: 'servers.play.invite.no-results', defaultMessage: 'No matching users found.' },
	avatar: { id: 'servers.play.invite.avatar', defaultMessage: "{username}'s avatar" },
	unavailable: {
		id: 'servers.play.invites-unavailable',
		defaultMessage:
			'Invitations are unavailable while an action is in progress or the player limit has been reached.',
	},
	link: { id: 'servers.play.invite.link', defaultMessage: 'Or use an invite link' },
	expiresHours: {
		id: 'servers.play.invite.expires-hours',
		defaultMessage: 'Your invite link expires in {count, plural, one {# hour} other {# hours}}.',
	},
	expiresDays: {
		id: 'servers.play.invite.expires-days',
		defaultMessage: 'Your invite link expires in {count, plural, one {# day} other {# days}}.',
	},
	editLink: { id: 'servers.play.invite.edit-link', defaultMessage: 'Edit invite link.' },
	copied: { id: 'servers.play.invite.copied', defaultMessage: 'Link copied' },
	copiedText: {
		id: 'servers.play.invite.copied-text',
		defaultMessage: 'The invite link has been copied to your clipboard.',
	},
	copyFailed: { id: 'servers.play.invite.copy-failed', defaultMessage: 'Failed to copy link' },
	failed: { id: 'servers.play.invite.failed', defaultMessage: 'Could not change the players' },
})

/** The shortest name worth a search. */
const MIN_SEARCH = 2
const HOUR = 3_600_000

type Status = 'available' | 'pending' | 'added'

/** The friends to invite, then the invited who are not friends, each with where they stand. */
export const candidatesOf = (
	friends: Friends['friends'],
	players: ReadonlyArray<ShareMember>,
): ReadonlyArray<SearchUser & { readonly status: Status }> => {
	const invited = new Map(players.map((player) => [player.id, player]))
	const accepted = friends.filter((friend) => friend.accepted)
	const known = new Set(accepted.map((friend) => friend.userId))
	const statusOf = (id: string): Status => {
		const player = invited.get(id)
		return player === undefined ? 'available' : player.joinedAt === null ? 'pending' : 'added'
	}
	return [
		...accepted.map(({ userId, username, avatarUrl }) => ({
			id: userId,
			username,
			avatarUrl,
			status: statusOf(userId),
		})),
		...players
			.filter((player) => !known.has(player.id))
			.map(({ id, username, avatarUrl }) => ({ id, username, avatarUrl, status: statusOf(id) })),
	]
}

const Message = UiSchema.TaggedEnum({
	Typed: { query: Schema.String },
	ChangedOpen: { open: Schema.Boolean },
	Picked: { user: SearchUser },
	ClickedPlayer: { user: SearchUser, remove: Schema.Boolean, clear: Schema.Boolean },
	ChangedPlayer: {},
	FailedPlayer: { reason: Schema.String },
	ClickedCopy: { link: Schema.String },
	Copied: {},
	FailedCopy: { reason: Schema.String },
	ToggledEditor: { open: Schema.Boolean },
	Hid: {},
})

const InvitePlayersModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const CopyLink = Command.make(
	'servers/CopyInviteLink',
	{ args: { link: Schema.String } },
	({ link }) =>
		Effect.tryPromise({
			try: () => navigator.clipboard.writeText(link),
			catch: String,
		}).pipe(
			Effect.match({
				onSuccess: () => Message.Copied(),
				onFailure: (reason) => Message.FailedCopy({ reason }),
			}),
		),
)

/**
 * Invites players to a server that is shared already: by name, from the friends list, or with a
 * link. The parent draws it while it is wanted and drops it on `Closed`.
 */
export const InvitePlayersModal = Html.component({
	name: 'InvitePlayersModal',
	props: Schema.Struct({ coreId: Schema.String, server: Server }),
	model: Schema.Struct({
		query: Schema.String,
		open: Schema.Boolean,
		picked: Schema.NullOr(SearchUser),
		editing: Schema.Boolean,
		closing: Schema.Boolean,
	}),
	message: Message,
	events: InvitePlayersModalEvents,
	reads: { intl: I18n },
	queries: {
		friends: { query: WatchFriends, args: () => ({}) },
		players: {
			query: ServerPlayers,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		link: {
			query: ServerPlayerLink,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		people: {
			query: SearchUsers,
			debounce: '250 millis',
			args: ({ model }) => {
				const query = model.query.trim()
				return query.length < MIN_SEARCH ? undefined : { query }
			},
		},
	},
})
	.make({
		init: () => ({ query: '', open: false, picked: null, editing: false, closing: false }),
		update: {
			Typed: ($, { query }) =>
				$.evolve({ query, picked: null, open: query.trim().length >= MIN_SEARCH }),
			ChangedOpen: ($, { open }) =>
				$.evolve({ open: open && $.model.query.trim().length >= MIN_SEARCH }),
			Picked: ($, { user }) => $.evolve({ query: user.username, picked: user, open: false }),
			// Adding from the search empties it; the friends keep what was typed.
			ClickedPlayer: ($, { user, remove, clear }) =>
				$.evolve(clear ? { query: '', picked: null, open: false } : {}).run(
					ChangePlayer.make({
						coreId: $.props.coreId,
						server: $.props.server,
						user,
						remove,
					}).pipe(
						Command.match({
							onSuccess: () => Message.ChangedPlayer(),
							onFailure: ({ reason }) => Message.FailedPlayer({ reason }),
						}),
					),
				),
			ChangedPlayer: ($) => $.model,
			FailedPlayer: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
			ClickedCopy: ($, { link }) => $.run(CopyLink.make({ link })),
			Copied: ($) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.copied),
							text: $.reads.intl.formatMessage(messages.copiedText),
							type: 'success',
						},
					}),
				),
			FailedCopy: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.copyFailed),
							text: reason,
							type: 'error',
						},
					}),
				),
			ToggledEditor: ($, { open }) => $.evolve({ editing: open }),
			Hid: ($) => $.evolve({ closing: true }).emit(InvitePlayersModalEvents.Closed()),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { coreId, server } = h.props
			const { friends, people } = h.queries
			const players = AsyncResult.isSuccess(h.queries.players) ? h.queries.players.value : []
			const link = AsyncResult.isSuccess(h.queries.link) ? h.queries.link.value : null
			const candidates = candidatesOf(
				AsyncResult.isSuccess(friends) ? friends.value.friends : [],
				players,
			)
			const me = AsyncResult.isSuccess(friends) ? friends.value.userId : null
			const left = playersLeft(players.length)
			const canInvite = !h.isRunning(ChangePlayer) && left > 0

			const found = (AsyncResult.isSuccess(people) ? people.value : []).filter(
				(user) =>
					user.id !== me &&
					!candidates.some((each) => each.id === user.id && each.status !== 'available'),
			)
			const typed = model.query.trim().toLowerCase()
			const target =
				model.picked ?? found.find((user) => user.username.toLowerCase() === typed) ?? null
			const searching = people.waiting || AsyncResult.isInitial(people)
			const face = (key: string, user: SearchUser) =>
				Avatar(h, {
					key,
					props: {
						src: user.avatarUrl,
						alt: t(messages.avatar, { username: user.username }),
						tintBy: user.username,
						size: '1.5rem',
						circle: true,
						noShadow: true,
					},
				})

			const add = Button(h, {
				type: 'colored',
				color: 'brand',
				disabled: !canInvite || target === null,
			})
				.class('shrink-0')
				.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.add))
			const search = Combobox(h, {
				key: 'search',
				props: {
					open: model.open,
					value: null,
					inputValue: model.query,
					items: found.map((user) => ({ value: user.id, label: user.username })),
					filter: 'none',
					autoHighlight: true,
					side: 'bottom',
					align: 'start',
					sideOffset: 8,
				},
				onEmit: {
					RequestedOpen: () => Message.ChangedOpen({ open: true }),
					RequestedClose: () => Message.ChangedOpen({ open: false }),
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
								placeholder: t(messages.search),
								icon: SearchIcon,
								type: 'search',
								autocomplete: 'off',
								autocorrect: 'off',
								autocapitalize: 'none',
								wrapperClass: 'w-full',
								input: (input) => combobox.input(input),
							}),
						),
						combobox
							.positioner(h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'))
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
												const user = found.find((each) => each.id === item.value)
												return combobox
													.item({ element: h.div.key(String(item.value)), value: item.value })
													.class(
														'flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-[10px] px-3 py-1.5 text-left data-[highlighted]:bg-surface-4',
													)
													.children(
														user !== undefined && face(`found-${user.id}`, user),
														h.span
															.class('min-w-0 truncate font-semibold text-primary')
															.children(item.label),
													)
											}),
										),
									),
							),
					),
			})

			const row = (user: (typeof candidates)[number]) =>
				h.div
					.key(user.id)
					.class('flex h-10 items-center justify-between gap-3 px-6')
					.children(
						h.a
							.attr('href', AppRoute.User.href({ params: { user: user.username } }))
							.class('inline-flex min-w-0 items-center gap-1.5 text-primary hover:underline')
							.children(
								face(`friend-${user.id}`, user),
								h.span.class('min-w-0 truncate text-base font-medium').children(user.username),
							),
						user.status === 'added'
							? Button(h, { type: 'quiet', disabled: true }).children(
									CheckIcon(h).attr('aria-hidden', 'true'),
									t(messages.added),
								)
							: user.status === 'pending'
								? Button(h, { type: 'outlined', disabled: h.isRunning(ChangePlayer) })
										.on('click', Message.ClickedPlayer({ user, remove: true, clear: false }))
										.children(t(commonMessages.cancelButton))
								: Button(h, { type: 'quiet', disabled: !canInvite })
										.on('click', Message.ClickedPlayer({ user, remove: false, clear: false }))
										.children(t(messages.invite)),
					)

			const hours =
				link === null
					? 0
					: Math.max(
							1,
							Math.ceil(
								(Date.parse(link.expiration) - DateTime.toEpochMillis(DateTime.nowUnsafe())) / HOUR,
							),
						)
			const url = link === null ? '' : inviteUrl(link.id)
			const body = h.div.class('flex max-h-[calc(100vh-12rem)] min-h-0 flex-col').children(
				h.div.class('shrink-0 border-0 border-b border-solid border-surface-5 p-6').children(
					h.div.class('flex items-start gap-2').children(
						search,
						canInvite
							? target === null
								? add
								: add.on(
										'click',
										Message.ClickedPlayer({ user: target, remove: false, clear: true }),
									)
							: HoverTip(h, {
									key: 'add',
									labelled: false,
									text: t(messages.unavailable),
									trigger: h.span.class('inline-flex shrink-0').children(add),
								}),
					),
				),
				h.div.class('relative flex min-h-0 flex-col bg-surface-2').children(
					ScrollFade(h, {
						key: 'friends',
						maxHeight: '25rem',
						content: h.div
							.class('px-6 py-4')
							.children(
								h.div
									.class('mb-2 text-base font-semibold text-primary')
									.children(t(messages.friends, { count: candidates.length })),
								candidates.length === 0
									? h.div
											.class('flex min-h-32 items-center justify-center text-secondary')
											.children(t(messages.noFriends))
									: h.div.class('-mx-6 flex flex-col').children(candidates.map(row)),
							),
					}),
				),
				link !== null &&
					h.div.class('shrink-0 border-0 border-t border-solid border-surface-5 p-6').children(
						h.div.class('flex flex-col gap-2').children(
							h.div.class('text-base font-semibold text-contrast').children(t(messages.link)),
							Button(h, { size: 'lg' })
								.class('w-full !justify-between text-left')
								.on('click', Message.ClickedCopy({ link: url }))
								.children(
									h.span
										.class('min-w-0 truncate text-base font-semibold text-primary')
										.children(url),
									ClipboardCopyIcon(h)
										.class('size-5 shrink-0 text-secondary')
										.attr('aria-hidden', 'true'),
								),
							h.p.class('m-0 text-base text-primary').children(
								hours < 48
									? t(messages.expiresHours, { count: hours })
									: t(messages.expiresDays, { count: Math.ceil(hours / 24) }),
								' ',
								h.button
									.attr('type', 'button')
									.class(
										'cursor-pointer border-0 bg-transparent p-0 text-base font-medium text-blue hover:underline',
									)
									.on('click', Message.ToggledEditor({ open: true }))
									.children(t(messages.editLink)),
							),
						),
					),
			)
			return h.div.class('contents').children(
				NewModal(h, {
					key: 'invite',
					props: {
						open: !model.closing,
						header: t(messages.header, { name: server.name }),
						width: 'min(34rem, calc(100vw - 2rem))',
						maxWidth: '34rem',
						noPadding: true,
						noblur: true,
					},
					onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
					slots: { body },
				}),
				model.editing &&
					link !== null &&
					InviteLinkEditor(h, {
						key: 'editor',
						props: { coreId, server, link, limit: left },
						onEmit: { Closed: () => Message.ToggledEditor({ open: false }) },
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				WatchFriends.layer,
				SearchUsers.layer,
				ServerPlayers.layer,
				ServerPlayerLink.layer,
				ChangePlayer.layer,
			),
		),
	)
