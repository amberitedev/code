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
import { commonMessages } from '@amberite/ui/utils/common-messages'
import minecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import ArchiveIcon from '@modrinth/assets/icons/archive.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import RestoreIcon from '@modrinth/assets/icons/restore.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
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
import { type Stop, stopOf } from '../stop.ts'

const SHOWN_ON_HOVER =
	'opacity-0 transition-opacity group-hover/card:opacity-100 group-has-[:focus-visible]/card:opacity-100'

/** A card gives way while it is pressed, but not under a press on its circle. */
const PRESSED = '[&:active:not(:has([data-pick]:active))]:scale-[0.95]'

type Sharing = Pick<Person, 'userId' | 'username' | 'displayName' | 'avatarUrl'>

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
	/** Each instance's group ids. */
	readonly memberships: Readonly<Record<string, ReadonlyArray<string>>>
	/** Everyone who shares something here, as far as their name is known. */
	readonly people: ReadonlyArray<Sharing>
	/** Only an account can hide something from its library. */
	readonly signedIn: boolean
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

const instanceIcon = <M>(h: Html.H<M>, compact: boolean, key: string, { id, iconPath }: Instance) =>
	InstanceIcon(h, {
		key,
		props: {
			instanceId: id,
			name: '',
			iconPath,
			size: '100%',
			noShadow: true,
			class: compact ? '!rounded-lg' : '!rounded-2xl',
		},
	})

/** The icon of a share this computer does not have. */
export const shareIcon = <M>(
	h: Html.H<M>,
	share: AccessibleShare,
	{
		key,
		size,
		class: className,
	}: { readonly key: string; readonly size: string; readonly class: string },
) =>
	drawnIcon(h, share.iconConfig, '') ??
	Avatar(h, {
		key,
		props: {
			src: share.icon,
			alt: '',
			size,
			tintBy: share.id,
			padTransparentCorners: true,
			noShadow: true,
			class: className,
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
		atPointer: true,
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
export const sharedBadge = <M>(
	h: Html.H<M>,
	{ intl, compact }: Pick<LibraryCardsState, 'intl' | 'compact'>,
	{ owner }: Sharer,
	className = '',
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
				className,
			)
			.children(CloudIcon(h).class(compact ? 'size-2.5' : 'size-4', '[stroke-width:2.5]')),
	})
}

/** Who shares something, or undefined when this computer cannot tell. */
export const sharedBy = (
	{ people }: Pick<LibraryCardsState, 'people'>,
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
export const waiting = <M>(h: Html.H<M>, compact: boolean, label: string) =>
	h.div
		.class('pointer-events-none absolute inset-0 z-[1] flex items-center justify-center')
		.children(
			h.div.class('absolute inset-0 bg-surface-1 opacity-30'),
			SpinnerIcon(h)
				.attrs({ role: 'img', 'aria-label': label })
				.class('relative text-contrast', compact ? 'size-5' : 'size-[30%]'),
		)

const FilledStarIcon: Icon = (h) => StarIcon(h).class('fill-current')

/** What each action on an instance does. One left out is not offered. */
interface InstanceActions<M> {
	readonly play: M
	/** Undefined while no game of the instance runs. */
	readonly stop: Stop<M> | undefined
	readonly favorite?: { readonly on: boolean; readonly toggle: M } | undefined
	readonly folder: (use: 'open' | 'copy') => M
	readonly icon: (change: 'pick' | 'remove') => M
	readonly editIcon: M
	readonly duplicate: M
	readonly shortcut: M
	readonly settings: M
	readonly removeFromGroup?: M | undefined
	readonly visibility?: ActionMenuOption<M> | undefined
	readonly delete: M
}

/** Hides an instance or a share from the library, or shows it there again. */
export const visibilityOption = <M>(
	intl: VIntl,
	hidden: boolean,
	onPick: M,
): ActionMenuOption<M> => ({
	id: 'hide',
	label: intl.formatMessage(hidden ? messages.unarchive : messages.archive),
	icon: hidden ? RestoreIcon : ArchiveIcon,
	onPick,
})

/** The menu of an instance, wherever it is listed. */
export const instanceOptions = <M>(
	intl: VIntl,
	instance: Instance,
	{
		starting,
		shift,
		iconMenu,
	}: {
		readonly starting: boolean
		readonly shift: boolean
		readonly iconMenu: { readonly open: boolean; readonly onOpenChange: (open: boolean) => M }
	},
	on: InstanceActions<M>,
): ReadonlyArray<ActionMenuOption<M>> => {
	const t = intl.formatMessage
	const installing = isInstalling(instance)
	const { launchBlocked } = instance
	const options: ReadonlyArray<ActionMenuOption<M> | false | undefined> = [
		on.stop
			? { ...on.stop, id: 'stop', icon: StopCircleIcon, danger: true }
			: !launchBlocked && {
					id: 'play',
					label: t(commonMessages.playButton),
					icon: PlayIcon,
					brand: true,
					disabled: installing,
					onPick: starting ? undefined : on.play,
				},
		on.favorite && {
			id: 'favorite',
			label: t(on.favorite.on ? messages.removeFromFavorites : messages.addToFavorites),
			icon: on.favorite.on ? FilledStarIcon : StarIcon,
			onPick: on.favorite.toggle,
		},
		{
			...folderOption(intl, shift, on.folder),
			divided: on.stop !== undefined || !launchBlocked || on.favorite !== undefined,
		},
		{
			id: 'edit-icon',
			label: t(messages.editIcon),
			icon: EditIcon,
			submenu: {
				...iconMenu,
				options: iconOptions<M>(intl, instance, { onChange: on.icon, onEdit: on.editIcon }),
			},
		},
		{
			id: 'duplicate',
			label: t(messages.duplicate),
			icon: CopyIcon,
			disabled: instance.installStage !== 'installed' || instance.quarantined,
			onPick: on.duplicate,
		},
		!launchBlocked && {
			id: 'create-shortcut',
			label: t(messages.createShortcut),
			icon: ExternalIcon,
			onPick: on.shortcut,
		},
		{
			id: 'settings',
			label: t(commonMessages.settingsLabel),
			icon: SettingsIcon,
			disabled: installing,
			onPick: on.settings,
		},
		on.removeFromGroup !== undefined && {
			id: 'remove-from-group',
			label: t(messages.removeFromGroup),
			icon: MinusIcon,
			onPick: on.removeFromGroup,
		},
		on.visibility,
		{
			id: 'delete',
			label: t(messages.deleteAction),
			icon: TrashIcon,
			danger: true,
			fillsOnHover: true,
			divided: true,
			onPick: on.delete,
		},
	]
	return options.filter((option) => option !== false && option !== undefined)
}

/** The menu of a share this computer does not have. */
export const shareOptions = <M>(
	intl: VIntl,
	share: AccessibleShare,
	on: { readonly install: M; readonly visibility: ActionMenuOption<M>; readonly giveUp: M },
): ReadonlyArray<ActionMenuOption<M>> => [
	{
		id: 'install',
		label: intl.formatMessage(commonMessages.installButton),
		icon: DownloadIcon,
		brand: true,
		onPick: on.install,
	},
	on.visibility,
	{
		id: 'give-up',
		label: intl.formatMessage(giveUpLabel([share]), { count: 1 }),
		icon: share.owned ? UnlinkIcon : LogOutIcon,
		warning: true,
		divided: true,
		onPick: on.giveUp,
	},
]

/**
 * An instance's menu in the library. `key` is the menu's, and `groupId` the group it opened in:
 * null outside the library's cards, where it is not favorited, grouped or hidden.
 */
export const instanceMenu = (
	state: LibraryMenuState,
	key: string,
	groupId: string | null,
	instance: Instance,
	play: LibraryMessage = LibraryMessage.ClickedPlay({ instanceId: instance.id }),
) => {
	const { id, name } = instance
	const groupIds = state.memberships[id] ?? []
	const favorite = groupIds.includes(FAVORITES_GROUP_ID)
	const setGroups = (groupIds: ReadonlyArray<string>) =>
		LibraryMessage.SetGroups({ instanceId: id, groupIds })
	return instanceOptions<LibraryMessage>(
		state.intl,
		instance,
		{
			starting: state.starting.includes(id),
			shift: state.shift,
			iconMenu: {
				open: state.menu === key && state.submenu === 'edit-icon',
				onOpenChange: (open) => LibraryMessage.ToggledSubmenu({ id: 'edit-icon', open }),
			},
		},
		{
			play,
			stop: stopOf(state.intl, state.running, id, (force) =>
				LibraryMessage.ClickedStop({ instanceId: id, force }),
			),
			favorite:
				groupId === null
					? undefined
					: {
							on: favorite,
							toggle: setGroups(
								favorite
									? groupIds.filter((other) => other !== FAVORITES_GROUP_ID)
									: [...groupIds, FAVORITES_GROUP_ID],
							),
						},
			folder: (use) => LibraryMessage.UsedFolder({ instanceId: id, use }),
			icon: (change) => LibraryMessage.ClickedIcon({ instanceId: id, change }),
			editIcon: LibraryMessage.ClickedEditIcon({ instanceId: id }),
			duplicate: LibraryMessage.ClickedDuplicate({ instanceId: id }),
			shortcut: LibraryMessage.ClickedCreateShortcut({ instance: { id, name } }),
			settings: LibraryMessage.ClickedSettings({ instanceId: id }),
			removeFromGroup:
				groupId !== null &&
				groupId !== FAVORITES_GROUP_ID &&
				groupId !== UNGROUPED &&
				groupIds.includes(groupId)
					? setGroups(groupIds.filter((other) => other !== groupId))
					: undefined,
			visibility:
				groupId !== null && state.signedIn
					? visibilityOption(state.intl, false, LibraryMessage.ClickedHide({ instanceId: id }))
					: undefined,
			delete: LibraryMessage.ClickedDelete({ instanceIds: [id] }),
		},
	)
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
	const stop = stopOf(state.intl, state.running, id, (force) =>
		LibraryMessage.ClickedStop({ instanceId: id, force }),
	)
	const starting = state.starting.includes(id)
	const installing = isInstalling(instance)
	// The engine refuses to repair locked content.
	const playable = instance.installStage === 'installed' || instance.contentLocked
	const size = compact ? 'md' : 'lg'
	const action = stop
		? Tooltip(h, {
				key: `stop:${key}`,
				text: stop.label,
				trigger: IconButton(h, {
					label: stop.label,
					type: 'colored',
					color: 'red',
					size,
					disabled: stop.disabled,
				})
					.on('click', stop.onPick)
					.children(StopCircleIcon(h).attr('aria-hidden', 'true')),
			})
		: select.selecting || installing || starting || (playable && instance.launchBlocked)
			? undefined
			: playable
				? Tooltip(h, {
						key: `play:${key}`,
						text: t(commonMessages.playButton),
						trigger: IconButton(h, {
							label: t(commonMessages.playButton),
							type: 'colored',
							color: 'brand',
							size,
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
							stop === undefined &&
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
		shareOptions<LibraryMessage>(intl, share, {
			install,
			visibility: visibilityOption(
				intl,
				false,
				LibraryMessage.ClickedHide({ instanceId: share.id }),
			),
			giveUp: LibraryMessage.ClickedGiveUp({ shares: [share] }),
		}),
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
						shareIcon(h, share, {
							key: `icon:${key}`,
							size: '100%',
							class: compact ? '!rounded-lg' : '!rounded-2xl',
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
