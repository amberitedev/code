import type { ListedInstance, ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { AccessibleShare } from '@amberite/client-runtime/queries/sharing'
import type { Person } from '@amberite/contracts/desktop'
import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID } from '@amberite/contracts/playing'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import minecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import StarIcon from '@modrinth/assets/icons/star.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import CloudIcon from '@modrinth/assets/icons/tags/categories/cloud.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { nameOf } from '@amberite/ui/utils/names'
import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { ServerIcon } from '../../servers/components/ServerIcon.ts'
import { runs } from '../../servers/servers.ts'
import { isInstalling, isPlaying, loaderLabel } from '../instance.ts'
import { isPicked, type LibrarySelection, pickKey, UNGROUPED } from '../library.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { giveUpLabel, messages } from '../libraryText.ts'
import { drawnIcon } from './DrawnIcon.ts'
import { folderOption, iconOptions } from './instanceMenu.ts'
import { LibraryCard } from './LibraryCard.ts'

const SHOWN_ON_HOVER =
	'opacity-0 transition-opacity group-hover/card:opacity-100 group-has-[:focus-visible]/card:opacity-100'

/** A card gives way while it is pressed, but not under a press on its circle. */
const PRESSED = '[&:active:not(:has([data-pick]:active))]:scale-[0.95]'

/** What the cards read of the library, the same for all of them. */
export interface LibraryCardsState {
	readonly intl: VIntl
	readonly compact: boolean
	readonly running: Parameters<typeof isPlaying>[0]
	/** The ids of the instances starting. */
	readonly starting: ReadonlyArray<string>
	/** The ids of the shares waiting to install. */
	readonly pending: ReadonlySet<string>
	readonly selection: LibrarySelection
	readonly shift: boolean
	/** The open right-click menu, and the menu open inside it. */
	readonly menu: string | null
	readonly submenu: string | null
	/** The user's own groups, in order. */
	readonly groups: ReadonlyArray<{ readonly id: string; readonly name: string }>
	/** Each instance's group ids. */
	readonly memberships: Readonly<Record<string, ReadonlyArray<string>>>
	readonly people: ReadonlyArray<Person>
	readonly repairing: boolean
	/** The keys of the cards being dragged. */
	readonly dragging: ReadonlyArray<string>
	/** Lets the card with this key be dragged to another group. */
	readonly draggable: <B extends View.PartTarget<'div'>>(
		card: B,
		key: string,
	) => ReturnType<B['attr']>
}

/** What a card's menu reads, without where the card can be dragged. */
export type LibraryMenuState = Omit<LibraryCardsState, 'dragging' | 'draggable'>

/** The picture of an instance's card while it is dragged. */
export const draggedCard = (
	h: Html.H<LibraryMessage>,
	{ compact }: Pick<LibraryCardsState, 'compact'>,
	instance: Instance,
) =>
	LibraryCard(h, {
		key: `preview:${instance.id}`,
		name: instance.name,
		about: loaderLabel(instance),
		compact,
		picture: instanceIcon(h, compact, `icon:preview:${instance.id}`, instance),
	}).class('opacity-90 shadow-lg')

const instanceIcon = (
	h: Html.H<LibraryMessage>,
	compact: boolean,
	key: string,
	{ id, iconPath }: Instance,
) =>
	InstanceIcon(h, {
		key,
		props: {
			instanceId: id,
			name: '',
			iconPath,
			size: '100%',
			class: compact ? '!rounded-lg' : '!rounded-2xl',
		},
	})

/** The card of `entry` in the group `groupId`. */
export const libraryCard = (
	h: Html.H<LibraryMessage>,
	state: LibraryCardsState,
	groupId: string,
	entry: ListedInstance,
) => {
	switch (entry._tag) {
		case 'Local':
			return instanceCard(h, state, groupId, entry.instance)
		case 'Server':
			return serverCard(h, state, entry)
		case 'Share':
			return shareCard(h, state, groupId, entry.share)
	}
}

const selectOf = (
	{ intl, selection, shift }: LibraryCardsState,
	groupId: string,
	{ id, name }: { readonly id: string; readonly name: string },
) => {
	const pick = { groupId, id }
	const selected = isPicked(selection, pick)
	return {
		selected,
		selecting: selection.picks.length > 0,
		rangeStart: shift && selection.anchor !== null && pickKey(selection.anchor) === pickKey(pick),
		label: intl.formatMessage(selected ? messages.deselect : messages.select),
		cardLabel: intl.formatMessage(selected ? messages.deselectWithName : messages.selectWithName, {
			name,
		}),
		onToggle: (range: boolean) => LibraryMessage.ToggledPick({ pick, range }),
	}
}

/** `card` with its actions on a right click. */
const withMenu = <R>(
	h: Html.H<LibraryMessage>,
	{ intl, menu }: LibraryCardsState,
	key: string,
	options: ReadonlyArray<ActionMenuOption<LibraryMessage> | false>,
	card: ReturnType<typeof LibraryCard<LibraryMessage, R>>,
) =>
	ActionMenu(h, {
		key: `menu:${key}`,
		label: intl.formatMessage(messages.instanceActions),
		open: menu === key,
		onOpenChange: (open) => LibraryMessage.ToggledMenu({ id: key, open }),
		options: options.filter((option) => option !== false),
		align: 'start',
		// The card itself is no tab stop: its link or button is.
		view: ({ context }) => context(card.attrs({ tabindex: '-1', 'data-shift-enter-menu': '' })),
	})

interface Sharer {
	/** Null is the user. */
	readonly owner: {
		readonly name: string
		readonly avatarUrl: string | null
		readonly server: boolean
	} | null
}

/** The cloud on a shared instance's picture, which says who shares it. */
const sharedBadge = (
	h: Html.H<LibraryMessage>,
	{ intl, compact }: LibraryCardsState,
	{ owner }: Sharer,
) => {
	const label =
		owner === null
			? intl.formatMessage(messages.sharedByYou)
			: intl.formatMessage(messages.sharedBy, { name: owner.name })
	return Tooltip(h, {
		key: 'shared',
		text: label,
		content:
			owner === null
				? undefined
				: IntlFormatted(h, {
						intl,
						messageId: messages.sharedByOwner,
						values: { name: owner.name },
						tags: {
							owner: (name) =>
								h.span.children(
									h.span.class('mx-1 inline-block align-middle').children(
										Avatar(h, {
											key: 'owner',
											props: {
												src: owner.avatarUrl ?? (owner.server ? minecraftServerIcon : null),
												alt: '',
												size: '18px',
												circle: !owner.server,
												noShadow: true,
												tintBy: owner.name,
											},
										}),
									),
									...name,
								),
						},
					}),
		// A link with no href, as a tooltip hangs on nothing else.
		trigger: h.a
			.attrs({ role: 'img', tabindex: '-1', 'aria-label': label })
			.class(
				'absolute z-[2] flex items-center justify-center rounded-full bg-white/70 text-surface-1',
				compact ? 'left-0 top-0 size-4' : 'left-1.5 top-1.5 size-6',
			)
			.children(CloudIcon(h).class(compact ? 'size-2.5' : 'size-4', '[stroke-width:2.5]')),
	})
}

/** Who shares something, or undefined when this computer cannot tell. */
const sharedBy = (
	{ people }: LibraryCardsState,
	owned: boolean,
	ownerId: string | null,
	server: { readonly name: string; readonly avatarUrl: string | null } | null = null,
): Sharer | undefined => {
	if (owned) return { owner: null }
	if (server !== null) return { owner: { ...server, server: true } }
	const person = people.find(({ userId }) => userId === ownerId)
	return person && { owner: { name: nameOf(person), avatarUrl: person.avatarUrl, server: false } }
}

// The spinner stands still: a turning one on every waiting card would repaint the whole time.
const waiting = (h: Html.H<LibraryMessage>, compact: boolean, label: string) =>
	h.div
		.class('pointer-events-none absolute inset-0 z-[1] flex items-center justify-center')
		.children(
			h.div.class('absolute inset-0 bg-surface-1 opacity-30'),
			SpinnerIcon(h)
				.attrs({ role: 'img', 'aria-label': label })
				.class('relative text-contrast', compact ? 'size-5' : 'size-[30%]'),
		)

/**
 * Whether installing the game again finishes a failed install. It brings no content back, so not
 * for one that stopped before its modpack or its share was in.
 */
const canRepair = ({ installStage, contentLocked, link, sharedInstance }: Instance) =>
	!contentLocked &&
	(installStage === 'packInstalled' ||
		(sharedInstance === null && (link === null || link._tag === 'ServerProject')))

const FilledStarIcon: Icon = (h) => StarIcon(h).class('fill-current')

/** What an instance's menu does, Play or Stop first. `key` is the menu's, and `groupId` the group it opened in. */
export const instanceMenu = (
	state: LibraryMenuState,
	key: string,
	groupId: string | null,
	instance: Instance,
): ReadonlyArray<ActionMenuOption<LibraryMessage>> => {
	const t = state.intl.formatMessage
	const { id, name } = instance
	const playing = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const installing = isInstalling(instance)
	const installed = instance.installStage === 'installed'
	const groupIds = state.memberships[id] ?? []
	const favorite = groupIds.includes(FAVORITES_GROUP_ID)
	const setGroups = (groupIds: ReadonlyArray<string>) =>
		LibraryMessage.SetGroups({ instanceId: id, groupIds })
	const submenu = (
		id: string,
		options: ReadonlyArray<ActionMenuOption<LibraryMessage> | false>,
	) => ({
		open: state.menu === key && state.submenu === id,
		onOpenChange: (open: boolean) => LibraryMessage.ToggledSubmenu({ id, open }),
		options: options.filter((option) => option !== false),
	})
	const options: ReadonlyArray<ActionMenuOption<LibraryMessage> | false> = [
		playing
			? {
					id: 'stop',
					label: t(commonMessages.stopButton),
					icon: StopCircleIcon,
					danger: true,
					onPick: LibraryMessage.ClickedStop({ instanceId: id }),
				}
			: {
					id: 'play',
					label: t(commonMessages.playButton),
					icon: PlayIcon,
					brand: true,
					disabled: !installed || starting,
					onPick: LibraryMessage.ClickedPlay({ instanceId: id }),
				},
		{
			id: 'favorite',
			label: t(favorite ? messages.removeFromFavorites : messages.addToFavorites),
			icon: favorite ? FilledStarIcon : StarIcon,
			onPick: setGroups(
				favorite
					? groupIds.filter((other) => other !== FAVORITES_GROUP_ID)
					: [...groupIds, FAVORITES_GROUP_ID],
			),
		},
		{
			...folderOption(state.intl, state.shift, (use) =>
				LibraryMessage.UsedFolder({ instanceId: id, use }),
			),
			divided: true,
		},
		{
			id: 'edit-icon',
			label: t(messages.editIcon),
			icon: EditIcon,
			submenu: submenu(
				'edit-icon',
				iconOptions<LibraryMessage>(state.intl, instance, {
					onChange: (change) => LibraryMessage.ClickedIcon({ instanceId: id, change }),
					onEdit: LibraryMessage.ClickedEditIcon({ instanceId: id }),
				}),
			),
		},
		{
			id: 'duplicate',
			label: t(messages.duplicate),
			icon: CopyIcon,
			disabled: !installed || instance.quarantined,
			onPick: LibraryMessage.ClickedDuplicate({ instanceId: id }),
		},
		{
			id: 'create-shortcut',
			label: t(messages.createShortcut),
			icon: ExternalIcon,
			onPick: LibraryMessage.ClickedCreateShortcut({ instance: { id, name } }),
		},
		{
			id: 'settings',
			label: t(commonMessages.settingsLabel),
			icon: SettingsIcon,
			disabled: installing,
			onPick: LibraryMessage.ClickedSettings({ instanceId: id }),
		},
		{
			id: 'add-to-group',
			label: t(messages.addToGroup),
			icon: SquarePlusIcon,
			submenu: submenu('add-to-group', [
				...state.groups.map((group) => {
					const member = groupIds.includes(group.id)
					return {
						id: `group:${group.id}`,
						label: group.name,
						icon: member ? CheckIcon : undefined,
						disabled: member,
						onPick: setGroups([...groupIds, group.id]),
					}
				}),
				{
					id: 'new-group',
					label: t(groupingMessages.newGroup),
					icon: SquarePlusIcon,
					divided: state.groups.length > 0,
					onPick: LibraryMessage.ClickedNewGroup({ instanceIds: [id] }),
				},
			]),
		},
		groupId !== null &&
			groupIds.includes(groupId) &&
			groupId !== FAVORITES_GROUP_ID &&
			groupId !== UNGROUPED && {
				id: 'remove-from-group',
				label: t(messages.removeFromGroup),
				icon: MinusIcon,
				onPick: setGroups(groupIds.filter((other) => other !== groupId)),
			},
		{
			id: 'hide',
			label: t(messages.hideFromLibrary),
			icon: EyeOffIcon,
			onPick: LibraryMessage.ClickedHide({ instanceId: id }),
		},
		{
			id: 'delete',
			label: t(messages.deleteAction),
			icon: TrashIcon,
			danger: true,
			divided: true,
			onPick: LibraryMessage.ClickedDelete({ instances: [{ id, name }] }),
		},
	]
	return options.filter((option) => option !== false)
}

/** An instance on this computer: the card opens it, and its button plays or stops it. */
const instanceCard = (
	h: Html.H<LibraryMessage>,
	state: LibraryCardsState,
	groupId: string,
	instance: Instance,
) => {
	const { intl, compact } = state
	const t = intl.formatMessage
	const { id, name } = instance
	const key = pickKey({ groupId, id })
	const select = selectOf(state, groupId, instance)
	const playing = isPlaying(state.running, id)
	const starting = state.starting.includes(id)
	const installing = isInstalling(instance)
	const installed = instance.installStage === 'installed'
	const size = compact ? 'md' : 'lg'
	const action = playing
		? Tooltip(h, {
				key: `stop:${key}`,
				text: t(commonMessages.stopButton),
				trigger: IconButton(h, {
					label: t(commonMessages.stopButton),
					type: 'colored',
					color: 'red',
					size,
				})
					.on('click', LibraryMessage.ClickedStop({ instanceId: id }))
					.children(StopCircleIcon(h).attr('aria-hidden', 'true')),
			})
		: select.selecting || installing || (!installed && !canRepair(instance))
			? undefined
			: installed
				? Tooltip(h, {
						key: `play:${key}`,
						text: t(commonMessages.playButton),
						trigger: IconButton(h, {
							label: t(commonMessages.playButton),
							type: 'colored',
							color: 'brand',
							size,
							disabled: starting,
						})
							.class(SHOWN_ON_HOVER)
							.on('click', LibraryMessage.ClickedPlay({ instanceId: id }))
							.children(PlayIcon(h).attr('aria-hidden', 'true').class('translate-x-px')),
					})
				: Tooltip(h, {
						key: `repair:${key}`,
						text: t(messages.repair),
						trigger: IconButton(h, {
							label: t(messages.repair),
							type: 'colored',
							color: 'brand',
							size,
							disabled: state.repairing,
						})
							.class(SHOWN_ON_HOVER)
							.on('click', LibraryMessage.ClickedRepair({ instanceId: id }))
							.children(DownloadIcon(h).attr('aria-hidden', 'true')),
					})
	const shared = instance.sharedInstance
	const by =
		shared === null
			? undefined
			: sharedBy(
					state,
					shared.role === 'owner',
					shared.managerId,
					shared.serverManagerName === null
						? null
						: { name: shared.serverManagerName, avatarUrl: shared.serverManagerIconUrl },
				)
	return withMenu(
		h,
		state,
		key,
		instanceMenu(state, key, groupId, instance),
		state.draggable(
			LibraryCard(h, {
				key,
				name,
				about: loaderLabel(instance),
				compact,
				press: {
					label: t(messages.openWithName, { name }),
					href: AppRoute.InstanceContent.href({ params: { id } }),
				},
				select,
				picture: h.div
					.class('contents')
					.children(
						instanceIcon(h, compact, `icon:${key}`, instance),
						by !== undefined && sharedBadge(h, state, by),
						(installing || starting) &&
							!playing &&
							waiting(h, compact, t(starting ? messages.loading : messages.installing)),
					),
				action,
			}).class(state.dragging.includes(key) ? 'opacity-50' : !select.selecting && PRESSED),
			key,
		),
	)
}

/**
 * A server on one of the account's Cores: the card opens its page. Dimmed while its Core is off,
 * and out of reach while instances are picked or dragged: it can't be in a group.
 */
const serverCard = (
	h: Html.H<LibraryMessage>,
	{ intl, compact, selection, dragging }: LibraryCardsState,
	{ server, coreId, coreName, online }: ServerOnCore,
) =>
	LibraryCard(h, {
		key: server.serverId,
		name: server.name,
		about: online
			? [runs(server) ?? intl.formatMessage(messages.notSetUp), coreName].join(' · ')
			: intl.formatMessage(messages.coreOffline, { name: coreName }),
		compact,
		inert: selection.picks.length > 0 || dragging.length > 0,
		press: {
			label: intl.formatMessage(messages.openWithName, { name: server.name }),
			href: AppRoute.ServerManageOverview.href({ params: { id: server.serverId } }),
		},
		picture: h.div.class('flex size-full', !online && 'opacity-50').children(
			ServerIcon(h, {
				key: `icon:${server.serverId}`,
				props: { coreId, coreName, serverId: server.serverId, icon: server.icon, size: 'fill' },
			}),
		),
	})

/** A share this computer does not have: the card installs it, and its menu gives it up. */
const shareCard = (
	h: Html.H<LibraryMessage>,
	state: LibraryCardsState,
	groupId: string,
	share: AccessibleShare,
) => {
	const { intl, compact } = state
	const t = intl.formatMessage
	const key = pickKey({ groupId, id: share.id })
	const pending = state.pending.has(share.id)
	const select = selectOf(state, groupId, share)
	const install = LibraryMessage.ClickedInstall({ shares: [share] })
	const by = sharedBy(state, share.owned, share.ownerId)
	const label = t(commonMessages.installButton)
	return withMenu(
		h,
		state,
		key,
		[
			{ id: 'install', label, icon: DownloadIcon, brand: true, disabled: pending, onPick: install },
			{
				id: 'give-up',
				label: t(giveUpLabel([share]), { count: 1 }),
				icon: share.owned ? UnlinkIcon : LogOutIcon,
				warning: true,
				divided: true,
				onPick: LibraryMessage.ClickedGiveUp({ shares: [share] }),
			},
		],
		LibraryCard(h, {
			key,
			name: share.name,
			about: loaderLabel(share),
			compact,
			press: pending
				? { label: t(messages.pendingInstall), onClick: undefined }
				: { label: t(messages.installWithName, { name: share.name }), onClick: install },
			select,
			picture: h.div.class('relative size-full bg-surface-1').children(
				h.div
					.class('size-full overflow-hidden opacity-25', compact ? 'rounded-lg' : 'rounded-2xl')
					.children(
						drawnIcon(h, share.iconConfig, '') ??
							Avatar(h, {
								key: `icon:${key}`,
								props: {
									src: share.icon,
									alt: '',
									size: '100%',
									tintBy: share.id,
									padTransparentCorners: true,
									class: compact ? '!rounded-lg' : '!rounded-2xl',
								},
							}),
					),
				by !== undefined && sharedBadge(h, state, by),
				pending && waiting(h, compact, t(messages.pendingInstall)),
			),
			actionClass: 'bottom-2 right-2',
			action:
				pending || select.selecting
					? undefined
					: compact
						? Tooltip(h, {
								key: `install:${key}`,
								text: label,
								trigger: IconButton(h, { label, type: 'colored', color: 'brand' })
									.class(SHOWN_ON_HOVER)
									.on('click', install)
									.children(DownloadIcon(h).attr('aria-hidden', 'true')),
							})
						: Button(h, { type: 'colored', color: 'brand', size: 'sm' })
								.class(SHOWN_ON_HOVER)
								.on('click', install)
								.children(DownloadIcon(h).attr('aria-hidden', 'true'), label),
		}),
	)
}
