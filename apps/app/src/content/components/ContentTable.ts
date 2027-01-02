import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { DragPreviewStack } from '@amberite/ui/components/base/DragPreviewStack'
import { GroupedRows } from '@amberite/ui/components/base/GroupedRows'
import { GroupHeader } from '@amberite/ui/components/base/GroupHeader'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { MAX_GROUP_NAME } from '../content-groups.ts'
import type { ContentSection, layOut } from '../content-view.ts'
import type { ContentEntry } from '../content.ts'
import { ContentMessage } from '../message.ts'
import { messages, sectionLabels } from '../messages.ts'
import {
	ContentRow,
	contentLayout,
	rowActionsOf,
	SERVER_LAYOUT,
	INSTANCE_SIDES_LAYOUT,
	SIDES_LAYOUT,
} from './ContentRow.ts'
import { ContentSummary, ContentVersion, summarize } from './ContentSummary.ts'
import { EnabledForHeader } from './EnabledFor.ts'
import type { SwitchTarget } from './SwitchVersionModal.ts'

/** Where a row's names link, and what it can switch from. */
export interface RowLinks {
	readonly project: string | undefined
	readonly version: string | undefined
	readonly switchTarget: SwitchTarget | undefined
}

/** One tab's files, under a header per section when they are grouped. */
export const ContentTable = (
	h: Html.H<ContentMessage>,
	{
		intl,
		list,
		linksOf,
		menus,
		locked,
		refused,
		selected,
		busy,
		installing,
		menuOpen,
		stuck,
		renaming,
	}: {
		readonly intl: VIntl
		readonly list: ReturnType<typeof layOut>
		readonly linksOf: (entry: ContentEntry) => RowLinks
		/** Whether a row ends in a menu, which only an instance's does. */
		readonly menus: boolean
		/** Nothing can be changed now, and why when there is something to say. */
		readonly locked: boolean
		readonly refused: string | undefined
		/** Paths of the selected files and of those a change is running on. */
		readonly selected: ReadonlyArray<string>
		readonly busy: ReadonlyArray<string>
		/** Paths of the files a change of version is replacing. */
		readonly installing: ReadonlyArray<string>
		/** The path of the row whose menu is open. */
		readonly menuOpen: string | null
		/** Whether the header is pinned to the top of the page. */
		readonly stuck: boolean
		/** The group just made, whose name is asked for. */
		readonly renaming: string | null
	},
) => {
	const t = intl.formatMessage
	const layout = list.sides
		? SIDES_LAYOUT
		: list.servers
			? INSTANCE_SIDES_LAYOUT
			: menus
				? contentLayout(
						list.shown.map((entry) =>
							rowActionsOf(entry, {
								menu: true,
								switchable: linksOf(entry).switchTarget !== undefined,
							}),
						),
					)
				: SERVER_LAYOUT
	const grouped = list.sections.length > 0
	const custom = list.groupBy === 'custom'
	const sections: ReadonlyArray<ContentSection> = grouped
		? list.sections
		: [{ id: list.type, group: null, entries: list.shown, collapsed: false }]
	const draggable = custom && sections.length > 1
	const paths = locked ? [] : list.shown.map(({ row }) => row.path)
	const allSelected = paths.length > 0 && paths.every((path) => selected.includes(path))
	const someSelected = !allSelected && paths.some((path) => selected.includes(path))
	const columnHeader = (label: string) =>
		h.span.attr('role', 'columnheader').class('font-semibold text-secondary').children(label)

	const row = (entry: ContentEntry) => {
		const { path } = entry.row
		const links = linksOf(entry)
		const replacing = installing.includes(path)
		return ContentRow(h, {
			entry,
			intl,
			layout,
			selected: selected.includes(path),
			disabled: locked || busy.includes(path) || replacing,
			installing: replacing,
			refused: locked
				? refused
				: busy.includes(path)
					? t(messages.pleaseWait)
					: replacing
						? t(commonMessages.installingLabel)
						: undefined,
			menu: menus
				? {
						open: menuOpen === path,
						onOpenChange: (open) => ContentMessage.ToggledRowMenu({ path, open }),
					}
				: null,
			dragHandle: draggable,
			projectHref: links.project,
			versionHref: links.version,
			onSelect: (range) => ContentMessage.SelectedRow({ path, range }),
			onPress: ContentMessage.Ignored(),
			onToggle: (enabled) =>
				ContentMessage.ClickedChange({ paths: [path], change: enabled ? 'enable' : 'disable' }),
			onUpdate:
				links.switchTarget === undefined || entry.update === null
					? undefined
					: ContentMessage.ClickedSwitchVersion({
							target: { ...links.switchTarget, initialVersionId: entry.update },
						}),
			onRemove: (immediately) => ContentMessage.ClickedRemove({ paths: [path], immediately }),
			onFreeze: (locked) =>
				ContentMessage.ClickedChange({ paths: [path], change: locked ? 'freeze' : 'unfreeze' }),
			onShowFile: ContentMessage.ClickedShowFile({ path }),
			onCopyLink: ContentMessage.ClickedCopyLink({
				url: `https://modrinth.com/${entry.type}/${entry.project?.slug ?? entry.project?.id ?? ''}`,
			}),
			onSwitchVersion:
				links.switchTarget && ContentMessage.ClickedSwitchVersion({ target: links.switchTarget }),
			showSide: list.servers,
			onSide: list.sides
				? (side, enabled) => ContentMessage.ClickedSide({ path, side, enabled })
				: undefined,
		})
	}

	const nameOf = ({ id, group }: ContentSection) => {
		const label = sectionLabels.get(id)
		return group?.name ?? (label === undefined ? id : t(label))
	}

	const sectionHeader = (section: ContentSection, over: boolean) => {
		const { id, group, entries, collapsed } = section
		const name = nameOf(section)
		const index = list.groups.findIndex((each) => each.id === id)
		return h.div
			.key(`header:${id}`)
			.attr('role', 'row')
			.class(
				'h-12 border-0 border-t border-solid border-surface-4 px-4 transition-colors duration-150',
				over && 'bg-surface-3',
			)
			.children(
				GroupHeader(h, {
					key: `group:${id}`,
					props: {
						name,
						count: entries.length,
						collapsed,
						editable: group !== null,
						renaming: renaming === id,
						maxNameLength: MAX_GROUP_NAME,
						canMoveUp: index > 0,
						canMoveDown: index !== -1 && index < list.groups.length - 1,
					},
					onEmit: {
						Toggled: () => ContentMessage.ToggledSection({ id }),
						Renamed: ({ name }) => ContentMessage.RenamedGroup({ groupId: id, name }),
						RefusedName: () => undefined,
						Renaming: () => ContentMessage.StartedRename({ groupId: id }),
						MovedUp: () => ContentMessage.ShiftedGroup({ groupId: id, by: -1 }),
						MovedDown: () => ContentMessage.ShiftedGroup({ groupId: id, by: 1 }),
						RequestedDelete: () => ContentMessage.ClickedDeleteGroup({ groupId: id, name }),
					},
				}),
			)
	}

	return (
		h.div
			// Made anew per tab, so its header says again whether it is pinned.
			.key(`table:${list.type}`)
			.attr('role', 'table')
			.class(
				'@container relative overflow-clip rounded-xl border border-solid border-surface-4 shadow-sm',
				stuck && 'border-t-0',
			)
			.children(
				h.div
					.attr('role', 'row')
					.class(
						layout.columns,
						layout.header,
						'sticky top-0 z-10 bg-surface-3',
						stuck
							? 'rounded-none border-0 border-y border-solid border-surface-4 shadow-md before:pointer-events-none before:absolute before:inset-x-0 before:-top-4 before:h-5 before:bg-surface-3'
							: 'rounded-t-xl',
					)
					.onMount(
						StickyObserverMount({ label: 'ContentTable' }).pipe(
							Mount.map((stuck) => ContentMessage.StuckHeader({ stuck })),
						),
					)
					.children(
						h.div.class('flex items-center gap-4', layout.project).children(
							draggable && h.span.class('size-5 shrink-0').attr('aria-hidden', 'true'),
							Checkbox(h, {
								key: 'select-all',
								value: allSelected,
								indeterminate: someSelected,
								disabled: paths.length === 0,
								class: 'shrink-0',
								description: t(commonMessages.selectAllLabel),
								onInput: () =>
									ContentMessage.SelectedAll({ paths: allSelected || someSelected ? [] : paths }),
							}),
							columnHeader(t(commonMessages.projectLabel)),
						),
						(list.sides || list.servers) && EnabledForHeader(h, intl),
						columnHeader(t(commonMessages.versionLabel)).class(layout.wideOnly),
						columnHeader(t(commonMessages.actionsLabel)).class('justify-self-end text-right'),
					),
				list.shown.length === 0 && !grouped
					? h.div
							.class('flex items-center justify-center py-12')
							.children(t(messages.noContentFound))
					: GroupedRows(h, {
							key: 'rows',
							props: {
								groups: sections.map(({ id, entries }) => ({
									id,
									rows: entries.map(({ row }) => row.path),
								})),
								selected,
								disabled: !custom || locked,
							},
							onEmit: {
								Moved: ({ ids, group }) => ContentMessage.MovedRows({ paths: ids, section: group }),
							},
							view: (rows) =>
								h.div.children(
									sections.map((section) =>
										rows
											.group(
												h.div
													.key(section.id)
													.attr('role', 'rowgroup')
													.attr('aria-label', grouped ? nameOf(section) : undefined),
												section.id,
											)
											.children(
												grouped && sectionHeader(section, rows.over === section.id),
												!section.collapsed &&
													section.entries.length === 0 &&
													section.group !== null &&
													h.div
														.key('empty')
														.attr('role', 'row')
														.class(
															'flex h-14 items-center border-0 border-t border-solid border-surface-4 px-4 text-secondary transition-colors duration-150',
															rows.over === section.id ? 'bg-surface-3' : 'bg-surface-2',
														)
														.children(t(messages.emptyGroup)),
												!section.collapsed &&
													section.entries.map((entry, index) =>
														rows
															.row(row(entry), entry.row.path)
															.class(
																'border-0 border-t border-solid border-surface-4 transition-[background-color,opacity,filter] duration-150',
																rows.over === section.id
																	? 'bg-surface-3'
																	: selected.includes(entry.row.path)
																		? 'bg-surface-2.5'
																		: index % 2 === 1
																			? 'bg-surface-1.5'
																			: 'bg-surface-2',
																draggable && !locked && 'hover:brightness-[1.15]',
																rows.dragging.includes(entry.row.path) && 'opacity-50',
															),
													),
											),
									),
									rows.preview(h.div.key('preview')).children(
										rows.held !== null &&
											DragPreviewStack(h, {
												held: rows.held,
												count: rows.dragging.length,
												sourceWidth: false,
												duration: 350,
												fadeLead: 150,
												draw: (path) => {
													const entry = list.shown.find(({ row }) => row.path === path)
													if (entry === undefined) return undefined
													const content = summarize(entry, intl)
													return h.div
														.class(
															'relative grid w-[34rem] max-w-[calc(100vw-2rem)] grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-4 rounded-2xl border border-solid border-surface-5 bg-surface-2 px-3 py-3 opacity-95 shadow-lg',
														)
														.children(
															ContentSummary(h, { key: `dragged:${path}`, intl, content }),
															ContentVersion(h, content),
														)
												},
											}),
									),
								),
						}),
			)
	)
}
