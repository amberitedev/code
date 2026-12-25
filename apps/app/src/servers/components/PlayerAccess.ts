import './PlayerAccess.css'

import { Cores } from '@amberite/client-runtime/core'
import { WatchAccount } from '@amberite/client-runtime/queries/desktop'
import { ServerActivity, ServerPlayerLists } from '@amberite/client-runtime/servers'
import type { LinkedMinecraftAccount } from '@amberite/contracts/backend'
import type { PlayerLists } from '@amberite/contracts/core'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { DropdownFilterValue } from '@amberite/ui/components/base/DropdownFilterBar'
import { GroupHeader } from '@amberite/ui/components/base/GroupHeader'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { TransitionGroup } from '@amberite/ui/transition'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CrownIcon from '@modrinth/assets/icons/crown.svg?view'
import ShareIcon from '@modrinth/assets/icons/share.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftHead } from '../../account/components/MinecraftHead.ts'
import { answer } from '../servers.ts'

const messages = defineMessages({
	heading: { id: 'servers.players.heading', defaultMessage: 'Players' },
	add: { id: 'button.add', defaultMessage: 'Add' },
	search: { id: 'servers.players.search', defaultMessage: 'Search or add a player...' },
	noMatch: {
		id: 'servers.players.no-match',
		defaultMessage: "No players matching ''{query}''",
	},
	noneLeft: { id: 'servers.players.none-left', defaultMessage: 'No players match these filters' },
	loadFailed: { id: 'servers.players.load-failed', defaultMessage: 'Players could not be loaded.' },
	showAll: { id: 'servers.players.show-all', defaultMessage: 'Show all {count}' },
	owner: { id: 'servers.players.owner', defaultMessage: 'Owner' },
	online: { id: 'servers.players.online', defaultMessage: 'Online' },
	offline: { id: 'servers.players.offline', defaultMessage: 'Offline' },
	banned: { id: 'servers.players.banned', defaultMessage: 'Banned' },
	operators: { id: 'servers.players.operators', defaultMessage: 'Operators' },
	sharedWith: { id: 'servers.players.shared-with', defaultMessage: 'Shared with' },
	addedByName: { id: 'servers.players.added-by-name', defaultMessage: 'Added by name' },
	operator: { id: 'servers.players.operator', defaultMessage: 'Operator' },
	makeOperator: { id: 'servers.players.make-operator', defaultMessage: 'Make operator' },
	operatorName: { id: 'servers.players.operator-name', defaultMessage: '{name} is an operator' },
	remove: { id: 'servers.players.remove', defaultMessage: 'Remove' },
	removeName: { id: 'servers.players.remove-name', defaultMessage: 'Remove {name}' },
	ban: { id: 'servers.players.ban', defaultMessage: 'Ban' },
	banName: { id: 'servers.players.ban-name', defaultMessage: 'Ban {name}' },
	banText: {
		id: 'servers.players.ban-text',
		defaultMessage: '{name} is kicked if they are online, and cannot join until you unban them.',
	},
	unban: { id: 'servers.players.unban', defaultMessage: 'Unban' },
	unbanName: { id: 'servers.players.unban-name', defaultMessage: 'Unban {name}' },
	unbanText: {
		id: 'servers.players.unban-text',
		defaultMessage: '{name} will be able to join again.',
	},
	unbanUnlistedText: {
		id: 'servers.players.unban-unlisted-text',
		defaultMessage: '{name} is not on the whitelist, so they still cannot join until you add them.',
	},
	notAdded: { id: 'servers.players.not-added', defaultMessage: 'Player could not be added' },
	notRemoved: { id: 'servers.players.not-removed', defaultMessage: 'Player could not be removed' },
	notBanned: { id: 'servers.players.not-banned', defaultMessage: 'Player could not be banned' },
	notUnbanned: {
		id: 'servers.players.not-unbanned',
		defaultMessage: 'Player could not be unbanned',
	},
	notOperator: {
		id: 'servers.players.not-operator',
		defaultMessage: 'Operator could not be changed',
	},
})

const Named = Schema.Struct({ id: Schema.String, name: Schema.String })
type Named = typeof Named.Type

const Change = Schema.TaggedUnion({
	Add: { name: Schema.String },
	Remove: { player: Named },
	SetOperator: { player: Named, on: Schema.Boolean },
	Ban: { player: Named },
	Unban: { player: Named },
})
type Change = typeof Change.Type

const FAILED = {
	Add: messages.notAdded,
	Remove: messages.notRemoved,
	SetOperator: messages.notOperator,
	Ban: messages.notBanned,
	Unban: messages.notUnbanned,
} satisfies Record<Change['_tag'], unknown>

const Section = Schema.Literals(['online', 'offline', 'banned'])
type Section = typeof Section.Type

/** How many players a section lists before "Show all", so that what is under the list stays near. */
const FIRST_SHOWN = 10

const Confirming = Schema.Struct({ action: Schema.Literals(['Ban', 'Unban']), player: Named })

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	Filtered: { key: Schema.String, values: Schema.Array(Schema.String) },
	Folded: { section: Section },
	ShowedAll: { section: Section },
	Asked: { change: Change },
	ClickedConfirm: { confirming: Confirming },
	Confirmed: {},
	ClosedConfirm: {},
	Changed: { change: Change },
	Failed: { change: Change, reason: Schema.String },
})
type Message = typeof Message.Type

export class ChangePlayerAccess extends Command.Service<ChangePlayerAccess>()(
	'servers/ChangePlayerAccess',
	{
		args: { coreId: Schema.String, serverId: Schema.String, change: Change },
		success: Message,
		invalidates: () => [ServerActivity],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, change }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							Change.match(change, {
								Add: ({ name }) => core.AllowPlayer({ serverId, name, id: null }),
								Remove: ({ player }) => core.DisallowPlayer({ serverId, id: player.id }),
								SetOperator: ({ player, on }) => core.SetOperator({ serverId, id: player.id, on }),
								Ban: ({ player }) => core.BanPlayer({ serverId, ...player, reason: null }),
								Unban: ({ player }) => core.UnbanPlayer({ serverId, id: player.id }),
							}),
						),
					).pipe(
						answer(
							() => Message.Changed({ change }),
							(reason) => Message.Failed({ change, reason }),
						),
					),
		),
	)
}

type Player = Named & {
	readonly section: Section
	readonly owner: boolean
	readonly operator: boolean
	readonly shared: boolean
	/** Why they are banned. */
	readonly reason: string | null
}

const plainId = (id: string) => id.replaceAll('-', '').toLowerCase()

/** A server that does not check accounts makes ids of version 3 from the names. */
const isFromName = (id: string) => plainId(id)[12] === '3'

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Everyone a server's lists name, once, with the owner first. Operators have no place of their own:
 * the row would go from under the pointer that made them one.
 */
export const playersOf = (
	{ allowed, banned }: PlayerLists,
	owner: ReadonlyArray<LinkedMinecraftAccount>,
	online: ReadonlyArray<string>,
): ReadonlyArray<Player> => {
	const isOwner = (player: Named) =>
		owner.some(
			({ id, name }) =>
				plainId(id) === plainId(player.id) || (name === player.name && isFromName(player.id)),
		)
	const isBanned = new Set(banned.map(({ id }) => id))
	return [
		...allowed
			.filter(({ id }) => !isBanned.has(id))
			.map((player) => ({
				...player,
				section: online.some((name) => sameName(name, player.name))
					? ('online' as const)
					: ('offline' as const),
				owner: isOwner(player),
				reason: null,
			})),
		...banned.map((player) => {
			const was = allowed.find(({ id }) => id === player.id)
			return {
				...player,
				section: 'banned' as const,
				owner: false,
				operator: was?.operator === true,
				shared: was?.shared === true,
			}
		}),
	].toSorted((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name))
}

/** The filters under the search, by the key they share when either will do. */
const FILTERS = [
	{
		key: 'role',
		value: 'operators',
		label: messages.operators,
		icon: TerminalSquareIcon,
		fits: ({ operator }: Player) => operator,
	},
	{
		key: 'access',
		value: 'shared',
		label: messages.sharedWith,
		icon: ShareIcon,
		fits: ({ shared, owner }: Player) => shared && !owner,
	},
	{
		key: 'access',
		value: 'added',
		label: messages.addedByName,
		icon: UserPlusIcon,
		fits: ({ shared, owner, section }: Player) => !shared && !owner && section !== 'banned',
	},
]

const columns = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4'

/** A row's action, there once the row is pointed at. */
const REVEALED =
	'opacity-0 focus-visible:opacity-100 group-hover/player:opacity-100 [@media(hover:none)]:opacity-100'

/** Who may join a server and who is banned from it. */
export const PlayerAccess = Html.component({
	name: 'PlayerAccess',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		/** The names of who is on the server now. */
		online: Schema.Array(Schema.String),
	}),
	model: Schema.Struct({
		/** What is typed, to find someone in the list or to add them to it. */
		search: Schema.String,
		filters: DropdownFilterValue,
		folded: Schema.Array(Section),
		/** The sections that list everyone in them. */
		whole: Schema.Array(Section),
		/** What the popup asks about. It stays while the popup closes. */
		confirming: Schema.NullOr(Confirming),
		confirmOpen: Schema.Boolean,
	}),
	restore: (model) => ({ ...model, confirmOpen: false }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		lists: {
			query: ServerPlayerLists,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
		account: { query: WatchAccount, args: () => ({}) },
	},
})
	.make({
		init: () => ({
			search: '',
			filters: {},
			folded: ['banned' as const],
			whole: [],
			confirming: null,
			confirmOpen: false,
		}),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			Filtered: ($, { key, values }) =>
				$.evolve({ filters: { ...$.model.filters, [key]: values } }),
			Folded: ($, { section }) =>
				$.evolve({
					folded: $.model.folded.includes(section)
						? $.model.folded.filter((each) => each !== section)
						: [...$.model.folded, section],
				}),
			ShowedAll: ($, { section }) => $.evolve({ whole: [...$.model.whole, section] }),
			Asked: ($, { change }) =>
				$.run(
					ChangePlayerAccess.make({ coreId: $.props.coreId, serverId: $.props.serverId, change }),
				),
			ClickedConfirm: ($, { confirming }) => $.evolve({ confirming, confirmOpen: true }),
			Confirmed: ($) =>
				$.model.confirming === null
					? $.model
					: $.run(
							ChangePlayerAccess.make({
								coreId: $.props.coreId,
								serverId: $.props.serverId,
								change: { _tag: $.model.confirming.action, player: $.model.confirming.player },
							}),
						),
			ClosedConfirm: ($) => $.evolve({ confirmOpen: false }),
			// The list then shows everyone again, with the one just added in it.
			Changed: ($, { change }) =>
				change._tag === 'Add' && sameName($.model.search.trim(), change.name)
					? $.evolve({ search: '' })
					: $.model,
			Failed: ($, { change, reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: $.reads.intl.formatMessage(FAILED[change._tag]),
							text: reason,
						},
					}),
				),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const result = h.queries.lists
			const lists: PlayerLists | undefined = AsyncResult.isSuccess(result)
				? result.value
				: AsyncResult.isFailure(result)
					? Option.getOrUndefined(result.previousSuccess)?.value
					: undefined
			const account = AsyncResult.getOrElse(h.queries.account, () => null)
			const players =
				lists === undefined
					? []
					: playersOf(
							lists,
							account?._tag === 'Known' ? account.minecraftAccounts : [],
							h.props.online,
						)
			const query = model.search.trim()
			const picked = (key: string) => model.filters[key] ?? []
			const shown = players.filter(
				(player) =>
					player.name.toLowerCase().includes(query.toLowerCase()) &&
					Object.keys(model.filters).every(
						(key) =>
							picked(key).length === 0 ||
							FILTERS.some(
								(filter) =>
									filter.key === key && picked(key).includes(filter.value) && filter.fits(player),
							),
					),
			)
			const busy = h.isRunning(ChangePlayerAccess)
			const canAdd =
				lists !== undefined &&
				!busy &&
				query !== '' &&
				!players.some(({ name }) => sameName(name, query))
			const { confirming } = model
			const canJoinOnceUnbanned =
				lists?.whitelistOn === false ||
				lists?.allowed.some(({ id }) => id === confirming?.player.id) === true

			const action = (
				player: Player,
				{
					key,
					text,
					label,
					icon,
					onClick,
					tone,
					pressed,
				}: {
					readonly key: string
					readonly text: string
					readonly label: string
					readonly icon: Icon
					readonly onClick: Message
					readonly tone: string
					readonly pressed?: boolean
				},
			) =>
				Tooltip(h, {
					key: `${key}-${player.id}`,
					text,
					trigger: IconButton(h, { label, type: 'quiet', size: 'sm', disabled: busy })
						.attr('aria-pressed', pressed === undefined ? undefined : pressed ? 'true' : 'false')
						.class(tone)
						.on('click', onClick)
						.children(icon(h)),
				})

			const actions = (player: Player) => {
				const { name, operator } = player
				const target = { id: player.id, name }
				if (player.section === 'banned')
					return action(player, {
						key: 'unban',
						text: t(messages.unban),
						label: t(messages.unbanName, { name }),
						icon: BanIcon,
						onClick: Message.ClickedConfirm({ confirming: { action: 'Unban', player: target } }),
						tone: '!text-red',
					})
				return [
					// Sharing lets them in, so taking them off here would not keep them out.
					!player.owner &&
						!player.shared &&
						action(player, {
							key: 'remove',
							text: t(messages.remove),
							label: t(messages.removeName, { name }),
							icon: XIcon,
							onClick: Message.Asked({ change: { _tag: 'Remove', player: target } }),
							tone: `text-secondary hover:text-contrast ${REVEALED}`,
						}),
					!player.owner &&
						action(player, {
							key: 'ban',
							text: t(messages.ban),
							label: t(messages.banName, { name }),
							icon: BanIcon,
							onClick: Message.ClickedConfirm({ confirming: { action: 'Ban', player: target } }),
							tone: `text-secondary hover:text-red ${REVEALED}`,
						}),
					action(player, {
						key: 'operator',
						text: t(operator ? messages.operator : messages.makeOperator),
						label: t(messages.operatorName, { name }),
						icon: TerminalSquareIcon,
						onClick: Message.Asked({
							change: { _tag: 'SetOperator', player: target, on: !operator },
						}),
						tone: operator ? '!text-brand' : `text-secondary hover:text-contrast ${REVEALED}`,
						pressed: operator,
					}),
				]
			}

			const row = (player: Player, index: number) => {
				const isBanned = player.section === 'banned'
				return h.div
					.key(player.id)
					.attr('role', 'row')
					.class(
						'player-row group/player border-0 border-t border-solid border-surface-4 transition-[filter] duration-100 hover:brightness-[1.15]',
						columns,
						index % 2 === 0 ? 'bg-surface-2' : 'bg-surface-1.5',
					)
					.children(
						h.div
							.attr('role', 'cell')
							.class('flex min-w-0 items-center gap-3')
							.children(
								Avatar(h, {
									key: `head-${player.id}`,
									props: {
										// Nobody has a skin under an id made from a name.
										src: minecraftHead(isFromName(player.id) ? player.name : player.id),
										size: '32px',
										class: isBanned ? 'player-head grayscale opacity-60' : 'player-head',
									},
								}),
								h.span
									.class('flex min-w-0 flex-col')
									.children(
										h.span
											.class('truncate font-medium', isBanned ? 'text-secondary' : 'text-contrast')
											.children(player.name),
										player.reason !== null &&
											h.span.class('truncate text-sm text-secondary').children(player.reason),
									),
								player.owner &&
									Tooltip(h, {
										key: `owner-${player.id}`,
										text: t(messages.owner),
										trigger: h.a
											.attrs({ role: 'img', 'aria-label': t(messages.owner) })
											.class('flex shrink-0 cursor-default')
											.children(CrownIcon(h).class('size-5 text-orange')),
									}),
							),
						h.div
							.attr('role', 'cell')
							.class('-mr-1.5 flex items-center justify-end')
							.children(actions(player)),
					)
			}

			const section = (name: Section) => {
				const inside = shown.filter((player) => player.section === name)
				if (inside.length === 0) return null
				// A search looks through what is folded too.
				const collapsed = model.folded.includes(name) && query === ''
				const whole = model.whole.includes(name) || query !== ''
				const listed = whole ? inside : inside.slice(0, FIRST_SHOWN)
				return h.div
					.key(name)
					.attrs({ role: 'rowgroup', 'aria-label': t(messages[name]) })
					.children(
						h.div
							.attr('role', 'row')
							.class('h-12 border-0 border-t border-solid border-surface-4 px-4')
							.children(
								GroupHeader(h, {
									key: `header-${name}`,
									props: {
										name: t(messages[name]),
										count: inside.length,
										collapsed,
										toggleDisabled: query !== '',
									},
									onEmit: {
										Toggled: () => Message.Folded({ section: name }),
										Renamed: () => undefined,
										RefusedName: () => undefined,
										Renaming: () => undefined,
										MovedUp: () => undefined,
										MovedDown: () => undefined,
										RequestedDelete: () => undefined,
									},
								}),
							),
						Collapsible(h, {
							key: `rows-${name}`,
							props: { collapsed, durationMs: 200, unmountFolded: true },
							slots: {
								body: h.div.children(
									TransitionGroup(h, {
										// Drawn afresh for another search, so only a change to someone is animated.
										key: JSON.stringify([query, model.filters, whole]),
										props: { name: 'player-row' },
										view: (group) =>
											h.div.children(listed.map((player, index) => group.el(row(player, index)))),
									}),
									listed.length < inside.length &&
										h.div
											.class(
												'flex h-12 items-center justify-center border-0 border-t border-solid border-surface-4 bg-surface-2',
											)
											.children(
												Button(h, { type: 'quiet', size: 'sm' })
													.on('click', Message.ShowedAll({ section: name }))
													.children(t(messages.showAll, { count: inside.length })),
											),
								),
							},
						}),
					)
			}

			return h.div.class('flex flex-col gap-4').children(
				h.h2
					.class('m-0 truncate text-2xl font-semibold text-contrast')
					.children(t(messages.heading)),
				h.form
					.attr('role', 'search')
					.on(
						'submit',
						canAdd
							? Message.Asked({ change: { _tag: 'Add', name: query } })
							: Message.Searched({ search: model.search }),
					)
					.children(
						ListToolbar(h, {
							key: 'toolbar',
							intl,
							search: {
								value: model.search,
								onInput: (search) => Message.Searched({ search }),
								placeholder: t(messages.search),
							},
							actions: [
								Button(h, {
									type: 'colored',
									color: 'brand',
									size: 'lg',
									nativeType: 'submit',
									disabled: !canAdd,
								}).children(UserPlusIcon(h), t(messages.add)),
							],
							filters: {
								categories: [],
								value: model.filters,
								onChange: (key, values) => Message.Filtered({ key, values }),
								// One that everyone or nobody fits would change nothing.
								quickFilters: FILTERS.filter(({ key, value, fits }) => {
									const fitting = players.filter(fits).length
									return picked(key).includes(value) || (fitting > 0 && fitting < players.length)
								}).map(({ key, value, label, icon }) => ({ key, value, label: t(label), icon })),
							},
						}),
					),
				lists === undefined
					? AsyncResult.isFailure(result) &&
							h.p
								.attr('role', 'status')
								.class('m-0 text-secondary')
								.children(t(messages.loadFailed))
					: (players.length > 0 || query !== '') &&
							h.div
								.attrs({ role: 'table', 'aria-label': t(messages.heading) })
								.class(
									'overflow-clip rounded-[20px] border border-solid border-surface-4 shadow-sm [&>:first-child>:first-child]:border-t-0',
								)
								.children(
									shown.length === 0
										? h.div
												.class(
													'flex h-24 items-center justify-center bg-surface-2 px-4 text-center text-secondary',
												)
												.children(
													query === '' ? t(messages.noneLeft) : t(messages.noMatch, { query }),
												)
										: Section.literals.map(section),
								),
				ConfirmModal(h, {
					key: 'confirm',
					props: {
						open: model.confirmOpen,
						title: t(confirming?.action === 'Unban' ? messages.unbanName : messages.banName, {
							name: confirming?.player.name ?? '',
						}),
						description: t(
							confirming?.action !== 'Unban'
								? messages.banText
								: canJoinOnceUnbanned
									? messages.unbanText
									: messages.unbanUnlistedText,
							{ name: confirming?.player.name ?? '' },
						),
						// A player's name may hold what Markdown reads as marks.
						markdown: false,
						proceedIcon: confirming?.action === 'Unban' ? CheckIcon : BanIcon,
						proceedLabel: t(confirming?.action === 'Unban' ? messages.unban : messages.ban),
						danger: confirming?.action !== 'Unban',
					},
					onEmit: {
						Proceed: () => Message.Confirmed(),
						Hide: () => Message.ClosedConfirm(),
						AfterHide: () => undefined,
					},
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(ServerPlayerLists.layer, WatchAccount.layer, ChangePlayerAccess.layer),
		),
	)
