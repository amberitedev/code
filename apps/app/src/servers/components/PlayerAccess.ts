import { Cores } from '@amberite/client-runtime/core'
import { WatchAccount } from '@amberite/client-runtime/queries/desktop'
import { ServerActivity, ServerPlayerLists } from '@amberite/client-runtime/servers'
import type { LinkedMinecraftAccount } from '@amberite/contracts/backend'
import type { PlayerLists } from '@amberite/contracts/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { UserAvatar } from '@amberite/ui/components/user/UserAvatar'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import AtSignIcon from '@modrinth/assets/icons/at-sign.svg?view'
import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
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
import { FocusSearch } from '../../sharing/components/AddFriendsRow.ts'
import { answer } from '../servers.ts'

const messages = defineMessages({
	heading: { id: 'servers.players.heading', defaultMessage: 'Players' },
	add: { id: 'button.add', defaultMessage: 'Add' },
	addPlayer: { id: 'servers.players.add', defaultMessage: 'Add player' },
	username: { id: 'servers.players.username', defaultMessage: 'Minecraft username' },
	alreadyListed: {
		id: 'servers.players.already-listed',
		defaultMessage: 'This player is already in the list',
	},
	search: { id: 'servers.players.search', defaultMessage: 'Search players...' },
	noMatch: {
		id: 'servers.players.no-match',
		defaultMessage: "No players matching ''{query}''",
	},
	loadFailed: { id: 'servers.players.load-failed', defaultMessage: 'Players could not be loaded.' },
	owner: { id: 'servers.players.owner', defaultMessage: 'Owner' },
	online: { id: 'servers.players.online', defaultMessage: 'Online' },
	offline: { id: 'servers.players.offline', defaultMessage: 'Offline' },
	banned: { id: 'servers.players.banned', defaultMessage: 'Banned' },
	bannedFor: { id: 'servers.players.banned-for', defaultMessage: 'Banned: {reason}' },
	removed: { id: 'servers.players.removed', defaultMessage: 'Removed' },
	removedButOpen: {
		id: 'servers.players.removed-whitelist-off',
		defaultMessage: 'Removed, but can still join while the whitelist is off',
	},
	remove: { id: 'servers.players.remove', defaultMessage: 'Remove' },
	removeName: { id: 'servers.players.remove-name', defaultMessage: 'Remove {name}' },
	undo: { id: 'servers.players.undo', defaultMessage: 'Undo' },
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
})

const Named = Schema.Struct({ id: Schema.String, name: Schema.String })
type Named = typeof Named.Type

const Change = Schema.TaggedUnion({
	/** With the `id` of someone taken off, whose name may be another's by now. */
	Add: { name: Schema.String, id: Schema.NullOr(Schema.String) },
	Remove: { player: Named },
	Ban: { player: Named },
	Unban: { player: Named },
})
type Change = typeof Change.Type

const FAILED = {
	Add: messages.notAdded,
	Remove: messages.notRemoved,
	Ban: messages.notBanned,
	Unban: messages.notUnbanned,
} satisfies Record<Change['_tag'], unknown>

const Confirming = Schema.Struct({ action: Schema.Literals(['Ban', 'Unban']), player: Named })

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	ToggledAdding: {},
	TypedName: { name: Schema.String },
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
								Add: ({ name, id }) => core.AllowPlayer({ serverId, name, id }),
								Remove: ({ player }) => core.DisallowPlayer({ serverId, id: player.id }),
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
	readonly state: 'owner' | 'allowed' | 'removed' | 'banned'
	readonly reason: string | null
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const STATE_ORDER: Record<Player['state'], number> = { owner: 0, allowed: 1, removed: 1, banned: 2 }

/**
 * Everyone a server's lists name, once. Those taken off keep their place, so that it can be undone:
 * whom the server is shared with, and those `removed` just now. The owner comes first and the banned
 * last.
 */
export const playersOf = (
	{ allowed, banned, removed: keptOff }: PlayerLists,
	owner: ReadonlyArray<LinkedMinecraftAccount>,
	removed: ReadonlyArray<Named>,
): ReadonlyArray<Player> => {
	const plain = (id: string) => id.replaceAll('-', '').toLowerCase()
	const isOwner = (player: Named) =>
		// A server that does not check accounts has ids of its own for the same names.
		owner.some(({ id, name }) => plain(id) === plain(player.id) || name === player.name)
	const listed = new Set([...allowed, ...banned].map(({ id }) => id))
	const isBanned = new Set(banned.map(({ id }) => id))
	const as = (state: Player['state'], { id, name }: Named, reason: string | null = null) => ({
		id,
		name,
		state,
		reason,
	})
	return [
		...allowed
			.filter(({ id }) => !isBanned.has(id))
			.map((player) => as(isOwner(player) ? 'owner' : 'allowed', player)),
		...keptOff.map((player) => as('removed', player)),
		...removed
			.filter(({ id, name }) => !listed.has(id) && !keptOff.some((each) => each.name === name))
			.map((player) => as('removed', player)),
		...banned.map((player) => as('banned', player, player.reason)),
	].toSorted((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name))
}

/** Who may join a server and who is banned from it, listed and added as friends are. */
export const PlayerAccess = Html.component({
	name: 'PlayerAccess',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		/** The names of who is on the server now. */
		online: Schema.Array(Schema.String),
	}),
	model: Schema.Struct({
		search: Schema.String,
		adding: Schema.Boolean,
		name: Schema.String,
		removed: Schema.Array(Named),
		/** What the popup asks about. It stays while the popup closes. */
		confirming: Schema.NullOr(Confirming),
		confirmOpen: Schema.Boolean,
	}),
	restore: (model) => ({ ...model, removed: [], confirmOpen: false }),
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
			adding: false,
			name: '',
			removed: [],
			confirming: null,
			confirmOpen: false,
		}),
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			ToggledAdding: ($) => $.evolve({ adding: !$.model.adding, name: '' }),
			TypedName: ($, { name }) => $.evolve({ name }),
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
			Changed: ($, { change }) =>
				Change.match(change, {
					Add: ({ name }) =>
						$.evolve({
							name: sameName($.model.name.trim(), name) ? '' : $.model.name,
							removed: $.model.removed.filter((each) => !sameName(each.name, name)),
						}),
					Remove: ({ player }) =>
						$.evolve({
							removed: [...$.model.removed.filter(({ id }) => id !== player.id), player],
						}),
					Ban: () => $.model,
					Unban: () => $.model,
				}),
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
			const t = h.reads.intl.formatMessage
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
							model.removed,
						)
			const query = model.search.trim().toLowerCase()
			const shown = players.filter(({ name }) => name.toLowerCase().includes(query))
			const busy = h.isRunning(ChangePlayerAccess)

			const name = model.name.trim()
			const taken = players.some((each) => each.state !== 'removed' && sameName(each.name, name))
			const cannotAdd = name === '' || taken || busy
			const { confirming } = model
			const canJoinOnceUnbanned =
				lists?.whitelistOn === false ||
				lists?.allowed.some(({ id }) => id === confirming?.player.id) === true

			const status = ({ state, reason }: Player, isOnline: boolean) =>
				state === 'banned'
					? reason === null
						? t(messages.banned)
						: t(messages.bannedFor, { reason })
					: state === 'removed'
						? t(lists?.whitelistOn === false ? messages.removedButOpen : messages.removed)
						: t(isOnline ? messages.online : messages.offline)

			const actions = (player: Player) => {
				const target = { id: player.id, name: player.name }
				if (player.state === 'owner')
					return h.span.class('text-sm font-medium text-secondary').children(t(messages.owner))
				if (player.state === 'removed')
					return Button(h, { size: 'sm', disabled: busy })
						.on('click', Message.Asked({ change: { _tag: 'Add', ...target } }))
						.children(t(messages.undo))
				if (player.state === 'banned')
					return Button(h, { size: 'sm', disabled: busy })
						.on(
							'click',
							Message.ClickedConfirm({ confirming: { action: 'Unban', player: target } }),
						)
						.children(t(messages.unban))
				return [
					Tooltip(h, {
						key: `ban-${player.id}`,
						text: t(messages.ban),
						trigger: IconButton(h, {
							label: t(messages.banName, { name: player.name }),
							type: 'quiet',
							size: 'sm',
							disabled: busy,
						})
							.class(
								'text-secondary opacity-0 hover:text-red focus-visible:opacity-100 group-hover/player:opacity-100 [@media(hover:none)]:opacity-100',
							)
							.on(
								'click',
								Message.ClickedConfirm({ confirming: { action: 'Ban', player: target } }),
							)
							.children(BanIcon(h)),
					}),
					Tooltip(h, {
						key: `remove-${player.id}`,
						text: t(messages.remove),
						trigger: IconButton(h, {
							label: t(messages.removeName, { name: player.name }),
							type: 'quiet',
							size: 'sm',
							disabled: busy,
						})
							.class('text-secondary hover:text-contrast')
							.on('click', Message.Asked({ change: { _tag: 'Remove', player: target } }))
							.children(XIcon(h)),
					}),
				]
			}

			const row = (player: Player) => {
				const isOut = player.state === 'removed' || player.state === 'banned'
				const isOnline = !isOut && h.props.online.some((each) => sameName(each, player.name))
				return h.li
					.key(player.id)
					.class(
						'group/player -mx-3 flex min-h-14 items-center gap-3 rounded-xl px-3 py-1.5 transition-colors duration-100 hover:bg-surface-3',
					)
					.children(
						UserAvatar(h, {
							key: `head-${player.id}`,
							src: minecraftHead(player.id),
							size: '36px',
							badge: isOnline,
							grayscale: isOut,
						}).class(isOut && 'opacity-60'),
						h.span
							.class('flex min-w-0 flex-1 flex-col')
							.children(
								h.span
									.class('truncate font-medium', isOut ? 'text-secondary' : 'text-contrast')
									.children(player.name),
								h.span
									.class(
										'truncate text-sm',
										player.state === 'banned' ? 'text-red' : 'text-secondary',
									)
									.children(status(player, isOnline)),
							),
						h.div.class('flex shrink-0 items-center gap-1').children(actions(player)),
					)
			}

			return h.div.class('flex flex-col').children(
				h.div.class('mb-3 flex items-center gap-2').children(
					h.h2
						.class('m-0 min-w-0 flex-1 truncate text-2xl font-semibold text-contrast')
						.children(t(messages.heading)),
					Button(h, { type: 'quiet' })
						.attr('aria-expanded', model.adding ? 'true' : 'false')
						.on('click', Message.ToggledAdding())
						.children(
							model.adding ? XIcon(h) : UserPlusIcon(h),
							t(model.adding ? commonMessages.cancelButton : messages.add),
						),
				),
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
						body: h.form
							.attr('aria-label', t(messages.addPlayer))
							.class('flex items-center gap-2')
							.onMount(FocusSearch({}))
							.on(
								'submit',
								cannotAdd
									? Message.TypedName({ name: model.name })
									: Message.Asked({ change: { _tag: 'Add', name, id: null } }),
							)
							.children(
								Input(h, {
									key: 'name',
									value: model.name,
									icon: AtSignIcon,
									placeholder: t(messages.username),
									inputAttrs: { 'aria-label': t(messages.username) },
									autocomplete: 'off',
									spellcheck: false,
									appearance: 'transparent',
									wrapperClass: 'min-w-0 flex-1 !border-surface-5',
									onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
								}),
								Tooltip(h, {
									key: 'add',
									text: taken ? t(messages.alreadyListed) : undefined,
									trigger: Button(h, {
										type: 'colored',
										color: 'brand',
										nativeType: 'submit',
										disabled: cannotAdd,
									}).children(UserPlusIcon(h), t(messages.addPlayer)),
								}),
							),
					},
				}),
				h.div.attr('role', 'search').children(
					Input(h, {
						key: 'search',
						value: model.search,
						icon: SearchIcon,
						clearable: true,
						appearance: 'transparent',
						wrapperClass: 'w-full !border-surface-5',
						placeholder: t(messages.search),
						onInput: (search) => Message.Searched({ search: String(search ?? '') }),
						onClear: Message.Searched({ search: '' }),
					}),
				),
				lists === undefined
					? AsyncResult.isFailure(result) &&
							h.p
								.attr('role', 'status')
								.class('m-0 mt-3 text-secondary')
								.children(t(messages.loadFailed))
					: shown.length === 0
						? h.p
								.class('m-0 mt-3 text-secondary')
								.children(t(messages.noMatch, { query: model.search.trim() }))
						: h.ul.class('m-0 mt-2 flex list-none flex-col p-0').children(shown.map(row)),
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
