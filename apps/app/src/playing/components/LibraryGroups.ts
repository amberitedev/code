import './Library.css'

import { FAVORITES_GROUP_ID } from '@amberite/contracts/playing'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { DragPreviewStack } from '@amberite/ui/components/base/DragPreviewStack'
import { GroupedRows } from '@amberite/ui/components/base/GroupedRows'
import { GroupHeader } from '@amberite/ui/components/base/GroupHeader'
import { ActionMenu, OpenMenusOnShiftEnter } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { AnimateHeight } from '@amberite/ui/composables/animated-size'
import type { VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { Transition, TransitionGroup } from '@amberite/ui/transition'
import { groupingMessages } from '@amberite/ui/utils/common-messages'
import ArrowDownIcon from '@modrinth/assets/icons/arrow-down.svg?view'
import ArrowUpIcon from '@modrinth/assets/icons/arrow-up.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import GripVerticalIcon from '@modrinth/assets/icons/grip-vertical.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import type { Html } from 'effect/ui/html'
import { SortableList } from 'effect/ui/kit'

import {
	isPicked,
	type LibraryGroup,
	type LibraryPick,
	MAX_GROUP_NAME_LENGTH,
	moveCards,
	pickKey,
	UNGROUPED,
} from '../library.ts'
import { LibraryMessage } from '../libraryMessage.ts'
import { messages } from '../libraryText.ts'
import { DropOutline } from './DropOutline.ts'
import { draggedCard, libraryCard, type LibraryCardsState } from './LibraryCards.ts'

/** The cards of a group in `grid`: they slide to a new place, and one that joins fades in. */
const cardGrid = (
	h: Html.H<LibraryMessage>,
	key: string,
	grid: ReturnType<Html.H<LibraryMessage>['div']['class']>,
	cards: ReadonlyArray<{ readonly key: string; readonly card: ReturnType<typeof libraryCard> }>,
) =>
	TransitionGroup(h, {
		key,
		props: { name: 'library-card' },
		view: (list) =>
			h.div
				.onMount(AnimateHeight({}))
				.children(
					grid.children(
						cards.map(({ key, card }) => list.el(h.div.key(key).class('min-w-0').children(card))),
					),
				),
	})

/** Every group but Favorites, which stays first, has a place the user picks. */
const isMovable = ({ id }: LibraryGroup) => id !== FAVORITES_GROUP_ID

const moved = (movable: ReadonlyArray<LibraryGroup>, from: number, to: number) => {
	const shown = movable.map(({ id }) => id)
	shown.splice(to, 0, ...shown.splice(from, 1))
	return LibraryMessage.MovedGroup({ shown })
}

const isOwnGroup = (id: string) => id !== UNGROUPED && id !== FAVORITES_GROUP_ID

type Area = ReturnType<Html.H<LibraryMessage>['div']['key']>
type Handle = ReturnType<typeof IconButton<LibraryMessage>>

/** How the library is grouped, the same for all its groups. */
interface GroupsOptions {
	/** Grouped by the user's groups, which take cards and can be reordered. */
	readonly byGroup: boolean
	/** The search is in use, which opens every group. */
	readonly searching: boolean
	/** False when the library shows as one list. */
	readonly headers: boolean
	readonly collapsed: ReadonlyArray<string>
	/** The group whose name is being typed over. */
	readonly renaming: string | null
}

/**
 * The library's groups, the user's own between Favorites and the ungrouped instances. Grouped by
 * them, a card is dragged to another group, and takes the picked ones along when it is one of them.
 */
export const LibraryGroups = (
	h: Html.H<LibraryMessage>,
	state: Omit<LibraryCardsState, 'dragging' | 'draggable'>,
	groups: ReadonlyArray<LibraryGroup>,
	options: GroupsOptions,
) => {
	// Only an instance on this computer can be in a group.
	const cards = new Map(
		groups.flatMap((group) =>
			group.entries.flatMap((entry) => {
				if (entry._tag !== 'Local') return []
				const pick: LibraryPick = { groupId: group.id, id: entry.id }
				return [[pickKey(pick), { pick, instance: entry.instance }] as const]
			}),
		),
	)
	const picked = [...cards.values()].filter(({ pick }) => isPicked(state.selection, pick))
	const picksOf = (keys: ReadonlyArray<string>) => keys.flatMap((key) => cards.get(key)?.pick ?? [])
	return GroupedRows(h, {
		key: 'groups',
		props: {
			groups: groups.map(({ id, entries }) => ({
				id,
				rows: entries
					.map((entry) => pickKey({ groupId: id, id: entry.id }))
					.filter((key) => cards.has(key)),
			})),
			selected: picked.map(({ pick }) => pickKey(pick)),
			disabled: !options.byGroup,
			copyable: true,
		},
		onEmit: {
			Moved: ({ ids, group, copy }) =>
				LibraryMessage.MovedCards({ cards: picksOf(ids), to: group, copy }),
		},
		view: (rows) => {
			const dragged = picksOf(rows.dragging)
			// A card already in the group from elsewhere has nowhere to go in it.
			const takes =
				rows.over !== null &&
				moveCards(state.memberships, dragged, rows.over, rows.copying).length > 0
					? rows.over
					: null
			const cardsState: LibraryCardsState = {
				...state,
				dragging: rows.dragging,
				draggable: (card, key) => rows.row(card, key),
			}
			const section = (group: LibraryGroup, handle?: Handle) =>
				groupSection(h, cardsState, group, {
					...options,
					handle,
					// A lone ungrouped section needs no header.
					headers: options.headers && !(groups.length === 1 && group.id === UNGROUPED),
					movable: options.byGroup ? groups.filter(isMovable) : [],
					takes: takes === group.id,
					target: (area) => rows.group(area, group.id),
				})
			return h.div.onMount(OpenMenusOnShiftEnter({})).children(
				Transition(h, {
					key: 'list',
					props: {
						enterActiveClass:
							'transition-opacity duration-200 ease-out motion-reduce:transition-none',
						enterFromClass: 'opacity-0',
						leaveActiveClass: 'hidden',
					},
					view: (transition) =>
						h.div.children(
							transition.el(
								h.div
									.key(options.byGroup ? 'own' : 'derived')
									.children(groupList(h, state.intl, groups, options.byGroup, section)),
							),
						),
				}),
				rows.preview(h.div.key('preview')).children(
					rows.held !== null && [
						DragPreviewStack(h, {
							held: rows.held,
							count: instanceCount(dragged),
							rounded: 'rounded-[20px]',
							draw: (key) => {
								const card = cards.get(key)
								return card && draggedCard(h, state, card.instance)
							},
						}),
						h.div
							.class(
								'absolute left-[min(calc(var(--drag-x)+4px),calc(100vw-220px))] top-[min(calc(var(--drag-y)+4px),calc(100vh-48px))] rounded-xl border border-solid border-surface-5 bg-surface-4 px-2 py-1.5 text-sm font-semibold text-contrast empty:hidden',
							)
							.children(
								dropHint(state, dragged, {
									hovered: rows.hovered,
									copies: takes !== null,
									copying: rows.copying,
								}),
							),
					],
				),
			)
		},
	})
}

const instanceCount = (picks: ReadonlyArray<LibraryPick>) => new Set(picks.map(({ id }) => id)).size

/** What letting go of the dragged cards would do, when it is not simply moving them. */
const dropHint = (
	{ intl, memberships }: Pick<LibraryCardsState, 'intl' | 'memberships'>,
	dragged: ReadonlyArray<LibraryPick>,
	{
		hovered,
		copies,
		copying,
	}: {
		readonly hovered: string | null
		/** The hovered group would take some of them. */
		readonly copies: boolean
		readonly copying: boolean
	},
) => {
	if (hovered === null) return copying ? intl.formatMessage(messages.duplicateToGroup) : undefined
	if (copies)
		return copying
			? intl.formatMessage(messages.duplicateIntoGroup, { count: instanceCount(dragged) })
			: undefined
	return dragged.some(({ groupId }) => groupId !== hovered) &&
		dragged.every(({ id }) => memberships[id]?.includes(hovered) === true)
		? intl.formatMessage(messages.alreadyInGroup)
		: undefined
}

const groupList = (
	h: Html.H<LibraryMessage>,
	intl: VIntl,
	groups: ReadonlyArray<LibraryGroup>,
	/** The groups after Favorites move by dragging. */
	canMove: boolean,
	section: (group: LibraryGroup, handle?: Handle) => ReturnType<typeof groupSection>,
) => {
	const movable = groups.filter(isMovable)
	if (!canMove || movable.length < 2)
		return TransitionGroup(h, {
			key: 'sections',
			props: { name: 'library-section' },
			view: (list) =>
				h.div
					.class('flex flex-col')
					.children(groups.map((group) => list.el(h.div.key(group.id).children(section(group))))),
		})
	const nameOf = (id: string) => {
		const group = movable.find((group) => group.id === id)
		return group === undefined ? '' : groupName(intl, group)
	}
	return h.div.class('flex flex-col').children(
		groups.filter((group) => group.id === FAVORITES_GROUP_ID).map((group) => section(group)),
		SortableList(h, {
			props: { items: movable.map(({ id }) => id) },
			onEmit: ({ from, to }) => moved(movable, from, to),
			view: (list) =>
				h.div.class('contents').children(
					list.list(h.div.class('flex flex-col')).children(
						movable.map((group) =>
							list
								.item({ element: h.div, id: group.id })
								.class(
									'rounded-xl data-[moving]:opacity-40 data-[drop-position=after]:shadow-[0_2px_0_0_var(--color-brand)] data-[drop-position=before]:shadow-[0_-2px_0_0_var(--color-brand)]',
								)
								.children(
									section(
										group,
										list
											.handle({
												element: IconButton(h, {
													label: intl.formatMessage(messages.moveGroup, {
														name: groupName(intl, group),
													}),
													type: 'quiet',
													size: 'sm',
												}),
												id: group.id,
											})
											.class(
												'cursor-grab opacity-0 transition-opacity focus-visible:opacity-100 group-hover/header:opacity-100',
											)
											.children(GripVerticalIcon(h)),
									),
								),
						),
					),
					list.status(h.div.class('sr-only')).children(
						list.announcement === undefined
							? ''
							: intl.formatMessage(
									list.announcement._tag === 'PickedUp'
										? messages.groupPickedUp
										: messages.groupMoved,
									{
										name: nameOf(list.announcement.id),
										position: list.announcement.position,
										count: list.announcement.count,
									},
								),
					),
				),
		}),
	)
}

const groupSection = (
	h: Html.H<LibraryMessage>,
	state: LibraryCardsState,
	group: LibraryGroup,
	options: GroupsOptions & {
		/** The groups that show and can be put in another order. */
		readonly movable: ReadonlyArray<LibraryGroup>
		/** Drags the group, when the user can reorder their groups. */
		readonly handle: Handle | undefined
		/** The cards held over the group would move to it. */
		readonly takes: boolean
		/** Lets cards be dropped on `area`. */
		readonly target: (area: Area) => Area
	},
) => {
	const { id, entries } = group
	const { byGroup, searching, headers, handle, movable } = options
	const t = state.intl.formatMessage
	const collapsed = headers && !searching && options.collapsed.includes(id)
	/** A group the user made, which they can rename, move and delete. */
	const own = byGroup && isOwnGroup(id)
	const index = movable.findIndex((other) => other.id === id)
	const canMoveUp = index > 0
	const canMoveDown = index !== -1 && index < movable.length - 1
	const moveButton = (label: string, icon: Icon, to: number, disabled: boolean) =>
		Tooltip(h, {
			key: `move:${id}:${to}`,
			text: label,
			trigger: IconButton(h, { label, type: 'quiet', size: 'sm', disabled })
				.on('click', moved(movable, index, to))
				.children(icon(h).attr('aria-hidden', 'true')),
		})
	const name = groupName(state.intl, group)
	const addLabel = t(messages.addToGroup)
	const area = options
		.target(h.div.key(id))
		.class('relative min-w-0 pb-3')
		.attrs(headers ? { role: 'group', 'aria-label': name } : {})
	const section = (root: typeof area) =>
		root.children(
			DropOutline(h, {
				key: `takes:${id}`,
				shown: options.takes,
				rested: collapsed ? LibraryMessage.ToggledGroup({ id }) : undefined,
			}),
			headers &&
				h.div
					.class(
						'group/header flex h-10 items-center border-0 border-b border-solid border-surface-5',
					)
					.children(
						GroupHeader(h, {
							key: `header:${id}`,
							props: {
								name,
								count: entries.length,
								collapsed,
								editable: own,
								renaming: options.renaming === id,
								maxNameLength: MAX_GROUP_NAME_LENGTH,
								validate: (name) => !['', 'none'].includes(name.trim().toLowerCase()),
								canMoveUp,
								canMoveDown,
							},
							onEmit: {
								Toggled: () => LibraryMessage.ToggledGroup({ id }),
								Renamed: ({ name }) => LibraryMessage.RenamedGroup({ id, name }),
								RefusedName: ({ name }) => LibraryMessage.RefusedGroupName({ name }),
								Renaming: ({ renaming }) => LibraryMessage.ChangedRenaming({ renaming }),
								MovedUp: () => moved(movable, index, index - 1),
								MovedDown: () => moved(movable, index, index + 1),
								RequestedDelete: ({ shift }) =>
									LibraryMessage.ClickedDeleteGroup({ id, ask: entries.length > 0 && !shift }),
							},
							slots: {
								actions:
									byGroup && id !== FAVORITES_GROUP_ID
										? h.div.class('contents').children(
												// The header has these itself for a group the user made.
												!own && [
													moveButton(
														t(groupingMessages.moveGroupUp),
														ArrowUpIcon,
														index - 1,
														!canMoveUp,
													),
													moveButton(
														t(groupingMessages.moveGroupDown),
														ArrowDownIcon,
														index + 1,
														!canMoveDown,
													),
												],
												Tooltip(h, {
													key: `add-to:${id}`,
													text: addLabel,
													trigger: IconButton(h, { label: addLabel, type: 'quiet', size: 'sm' })
														.on('click', LibraryMessage.ClickedGroupMembers({ id }))
														.children(SquarePlusIcon(h).attr('aria-hidden', 'true')),
												}),
											)
										: null,
							},
						}),
						handle,
					),
			Collapsible(h, {
				key: `cards:${id}`,
				props: { collapsed, durationMs: 200, overflowVisible: true, unmountFolded: true },
				slots: {
					body:
						entries.length === 0
							? h.p
									.class('m-0 min-h-[55px] pl-0.5 pt-3.5 text-base text-secondary opacity-80')
									.children(t(messages.emptyGroup))
							: cardGrid(
									h,
									`grid:${id}`,
									h.div.class(
										'grid gap-3',
										headers && 'pt-2.5',
										state.compact
											? 'grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]'
											: 'grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] xl:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]',
									),
									entries.map((entry) => ({
										key: entry.id,
										card: libraryCard(h, state, id, entry),
									})),
								),
				},
			}),
		)
	const menu = `group-menu:${id}`
	// Any other group has only what the page's own menu has.
	return own
		? ActionMenu(h, {
				key: menu,
				label: t(messages.groupActions),
				open: state.menu === menu,
				onOpenChange: (open) => LibraryMessage.ToggledMenu({ id: menu, open }),
				options: [
					...newOptions(state.intl),
					{
						id: 'add-to-group',
						label: addLabel,
						icon: SquarePlusIcon,
						onPick: LibraryMessage.ClickedGroupMembers({ id }),
					},
					{
						id: 'rename',
						label: t(messages.editGroupName),
						icon: EditIcon,
						onPick: LibraryMessage.ClickedRename({ id }),
					},
					{
						id: 'delete',
						label: t(groupingMessages.deleteGroup),
						icon: TrashIcon,
						danger: true,
						divided: true,
						onPick: LibraryMessage.ClickedDeleteGroup({ id, ask: entries.length > 0 }),
					},
				],
				align: 'start',
				view: ({ context }) => section(context(area.attr('tabindex', '-1')).class('outline-none')),
			})
		: section(area)
}

/** What a right click offers anywhere in the library. */
export const newOptions = (intl: VIntl) => [
	{
		id: 'new-instance',
		label: intl.formatMessage(messages.newInstance),
		icon: PlusIcon,
		onPick: LibraryMessage.ClickedNewInstance(),
	},
	{
		id: 'new-group',
		label: intl.formatMessage(groupingMessages.newGroup),
		icon: SquarePlusIcon,
		onPick: LibraryMessage.ClickedNewGroup({ instanceIds: [] }),
	},
]

const instanceTypes = new Map<string, (typeof messages)['custom' | 'modpack' | 'server']>([
	['instanceType:custom', messages.custom],
	['instanceType:modpack', messages.modpack],
	['instanceType:server', messages.server],
])

const groupName = (intl: VIntl, { id, name }: LibraryGroup) => {
	if (id === UNGROUPED) return intl.formatMessage(groupingMessages.ungrouped)
	const type = instanceTypes.get(id)
	if (type !== undefined) return intl.formatMessage(type)
	// A server with nothing installed has no game version or loader.
	return name === '' ? intl.formatMessage(messages.notSetUp) : name
}
