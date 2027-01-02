import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import GripVerticalIcon from '@modrinth/assets/icons/grip-vertical.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import type { Html } from 'effect/ui/html'

import { type ContentEntry, isOn } from '../content.ts'
import { type ContentSide, sidesOf } from '../sides.ts'
import { CompactVersion, ContentSummary, ContentVersion, summarize } from './ContentSummary.ts'
import { DeleteContentButton } from './DeleteContentButton.ts'
import { EnabledFor, OnlyFor } from './EnabledFor.ts'

const messages = defineMessages({
	selectProject: { id: 'content.card.select-project', defaultMessage: 'Select {project}' },
	frozen: {
		id: 'content.card.frozen',
		defaultMessage: 'This project is locked to its current version until unfrozen.',
	},
	freezeContent: { id: 'app.instance.mods.freeze-content', defaultMessage: 'Freeze version' },
	unfreezeContent: { id: 'app.instance.mods.unfreeze-content', defaultMessage: 'Unfreeze version' },
})

/** Which actions a row ends in, as its layout makes room for them. */
interface RowActions {
	/** The lock, the update or the switch, in one slot. */
	readonly version: boolean
	readonly toggle: boolean
	readonly remove: boolean
	readonly menu: boolean
}

export const rowActionsOf = (
	{ row, managed, update }: ContentEntry,
	{ menu, switchable }: { readonly menu: boolean; readonly switchable: boolean },
): RowActions => ({
	version: row.locked || update !== null || (!managed && switchable),
	toggle: !managed,
	remove: !managed,
	menu,
})

// Modrinth's widths: 36px buttons and a 48px toggle, 8px apart.
const actionsWidth = ({ version, toggle, remove, menu }: RowActions) => {
	const widths = [version && 36, toggle && 48, remove && 36, menu && 36].filter(
		(width) => width !== false,
	)
	return widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * 8
}

/** The layout with every action, 180px of them. */
const CONTENT_LAYOUT: ContentLayout = {
	columns:
		'grid grid-cols-[minmax(0,1fr)] @[460px]:grid-cols-[minmax(0,1.2fr)_180px] @[764px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_180px] items-center gap-x-4 px-3',
	project: 'col-span-full @[460px]:col-span-1',
	wideOnly: 'hidden @[764px]:flex',
	narrowOnly: '@[764px]:hidden',
	row: 'h-[117px] gap-y-2 py-3 @[460px]:h-[74px] @[460px]:gap-y-0 @[460px]:py-0',
	header: 'gap-y-2 py-2 @[460px]:h-12 @[460px]:gap-y-0 @[460px]:py-0',
}

/**
 * The columns every row and the header share: the project, its version, then the actions, as wide
 * as the widest row's. Inside an `@container` table too narrow for a version column the version
 * folds under the project, and narrower than 240px of project beside the actions, the actions go
 * under it. Each width has its own classes, which Tailwind only finds written out.
 */
const NARROWER_LAYOUTS: ReadonlyArray<ContentLayout & { readonly width: number }> = [
	{
		width: 64,
		columns:
			'grid grid-cols-[minmax(0,1fr)] @[344px]:grid-cols-[minmax(0,1.2fr)_64px] @[648px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_64px] items-center gap-x-4 px-3',
		project: 'col-span-full @[344px]:col-span-1',
		wideOnly: 'hidden @[648px]:flex',
		narrowOnly: '@[648px]:hidden',
		row: 'h-[117px] gap-y-2 py-3 @[344px]:h-[74px] @[344px]:gap-y-0 @[344px]:py-0',
		header: 'gap-y-2 py-2 @[344px]:h-12 @[344px]:gap-y-0 @[344px]:py-0',
	},
	{
		width: 80,
		columns:
			'grid grid-cols-[minmax(0,1fr)] @[360px]:grid-cols-[minmax(0,1.2fr)_80px] @[664px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_80px] items-center gap-x-4 px-3',
		project: 'col-span-full @[360px]:col-span-1',
		wideOnly: 'hidden @[664px]:flex',
		narrowOnly: '@[664px]:hidden',
		row: 'h-[117px] gap-y-2 py-3 @[360px]:h-[74px] @[360px]:gap-y-0 @[360px]:py-0',
		header: 'gap-y-2 py-2 @[360px]:h-12 @[360px]:gap-y-0 @[360px]:py-0',
	},
	{
		width: 136,
		columns:
			'grid grid-cols-[minmax(0,1fr)] @[416px]:grid-cols-[minmax(0,1.2fr)_136px] @[720px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_136px] items-center gap-x-4 px-3',
		project: 'col-span-full @[416px]:col-span-1',
		wideOnly: 'hidden @[720px]:flex',
		narrowOnly: '@[720px]:hidden',
		row: 'h-[117px] gap-y-2 py-3 @[416px]:h-[74px] @[416px]:gap-y-0 @[416px]:py-0',
		header: 'gap-y-2 py-2 @[416px]:h-12 @[416px]:gap-y-0 @[416px]:py-0',
	},
]

export interface ContentLayout {
	readonly columns: string
	readonly project: string
	readonly wideOnly: string
	readonly narrowOnly: string
	readonly row: string
	readonly header: string
}

/** An instance's layout, for rows that end in `actions`. The first width fits the "Actions" header. */
export const contentLayout = (actions: ReadonlyArray<RowActions>): ContentLayout => {
	const widest = Math.max(0, ...actions.map(actionsWidth))
	return NARROWER_LAYOUTS.find(({ width }) => width >= widest) ?? CONTENT_LAYOUT
}

/** The same for a server's rows, which have no menu. */
export const SERVER_LAYOUT: ContentLayout = {
	project: '',
	row: 'h-[74px]',
	header: 'h-12',
	columns:
		'grid grid-cols-[minmax(0,1.2fr)_136px] @[720px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_136px] items-center gap-x-4 px-3',
	wideOnly: 'hidden @[720px]:flex',
	narrowOnly: '@[720px]:hidden',
}

/** The same with Enabled for after the project. Too narrow for three columns, the project has a line to itself. */
export const SIDES_LAYOUT: ContentLayout = {
	columns:
		'grid grid-cols-[minmax(0,1fr)_auto] @[596px]:grid-cols-[minmax(0,1.2fr)_minmax(164px,0.4fr)_136px] @[900px]:grid-cols-[minmax(0,1.2fr)_minmax(164px,0.4fr)_minmax(0,1fr)_136px] items-center gap-x-4 px-3',
	project: 'col-span-2 @[596px]:col-span-1',
	wideOnly: 'hidden @[900px]:flex',
	narrowOnly: '@[900px]:hidden',
	row: 'gap-y-2 py-3 @[596px]:h-[74px] @[596px]:py-0',
	header: 'h-12',
}

/** The same for an instance, whose rows can have more actions. */
export const INSTANCE_SIDES_LAYOUT: ContentLayout = {
	...SIDES_LAYOUT,
	columns:
		'grid grid-cols-[minmax(0,1fr)_auto] @[640px]:grid-cols-[minmax(0,1.2fr)_minmax(110px,0.4fr)_180px] @[900px]:grid-cols-[minmax(0,1.2fr)_minmax(110px,0.4fr)_minmax(0,1fr)_180px] items-center gap-x-4 px-3',
	project: 'col-span-2 @[640px]:col-span-1',
	row: 'gap-y-2 py-3 @[640px]:h-[74px] @[640px]:py-0',
}

/**
 * One file of the content list. While it is `disabled` it can't be selected or changed; a file a
 * shared instance manages can be selected and grouped, but not changed. One `installing` is
 * disabled too, and shows it on its icon.
 */
export const ContentRow = <M>(
	h: Html.H<M>,
	{
		entry,
		intl,
		layout,
		selected,
		disabled,
		installing,
		refused,
		menu,
		dragHandle,
		projectHref,
		versionHref,
		onSelect,
		onPress,
		onToggle,
		onUpdate,
		onRemove,
		onFreeze,
		onCopyLink,
		onShowFile,
		onSwitchVersion,
		onSide,
		showSide = false,
	}: {
		readonly entry: ContentEntry
		readonly intl: VIntl
		readonly layout: ContentLayout
		readonly selected: boolean
		readonly disabled: boolean
		readonly installing: boolean
		/** Why it is disabled, when there is something to say. */
		readonly refused: string | undefined
		/** The row's menu, which only an instance's has. */
		readonly menu: { readonly open: boolean; readonly onOpenChange: (open: boolean) => M } | null
		readonly dragHandle: boolean
		/** Set when Modrinth knows the file, as is `versionHref`. */
		readonly projectHref: string | undefined
		readonly versionHref: string | undefined
		readonly onSelect: (range: boolean) => M
		/** Answers a press that starts a selection, so the browser doesn't select text with it. */
		readonly onPress: M
		readonly onToggle: (enabled: boolean) => M
		/** Unset while what it can move to is not known yet, as is `onSwitchVersion`. */
		readonly onUpdate: M | undefined
		readonly onRemove: (immediately: boolean) => M
		readonly onFreeze: (locked: boolean) => M
		readonly onCopyLink: M
		readonly onShowFile: M
		/** Set when it can move to another version. */
		readonly onSwitchVersion: M | undefined
		/** Says when only players or only servers use it. */
		readonly showSide?: boolean
		/** Set in a list with the Enabled for column. */
		readonly onSide: ((side: ContentSide, enabled: boolean) => M) | undefined
	},
) => {
	const { row, title, project, managed } = entry
	const t = intl.formatMessage
	const summary = summarize(entry, intl)
	const sides = sidesOf(entry)
	const actions = rowActionsOf(entry, {
		menu: menu !== null,
		switchable: onSwitchVersion !== undefined,
	})
	const content = {
		...summary,
		// A disabled row is dimmed whole.
		enabled: summary.enabled || disabled,
		installing,
		projectHref,
		versionHref,
	}
	const key = row.path
	const updateLabel = refused ?? t(commonMessages.updateButton)
	const selects = ({ shift, ctrl, meta }: Modifiers) => !disabled && (shift || ctrl || meta)
	const switchLabel = refused ?? t(commonMessages.switchVersionButton)
	const moreLabel = t(commonMessages.moreOptionsButton)
	const toggle = Toggle(h, {
		key: `toggle:${key}`,
		value: isOn(entry),
		disabled,
		label: title,
		onInput: onToggle,
	})
	const options: ReadonlyArray<ActionMenuOption<M>> = [
		{
			id: 'show-file',
			label: t(commonMessages.showFileButton),
			icon: FolderOpenIcon,
			onPick: onShowFile,
		},
		...(project?.slug
			? [
					{
						id: 'copy-link',
						label: t(commonMessages.copyLinkButton),
						icon: ClipboardCopyIcon,
						onPick: onCopyLink,
					},
				]
			: []),
		...(managed
			? []
			: [
					{
						id: row.locked ? 'unfreeze-content' : 'freeze-content',
						label: t(row.locked ? messages.unfreezeContent : messages.freezeContent),
						icon: row.locked ? LockOpenIcon : LockIcon,
						onPick: onFreeze(!row.locked),
						divided: true,
					},
				]),
	]
	return (
		h.div
			.key(key)
			.attr('role', 'row')
			// The row is what a drag picks up, not a link or picture in it.
			.class(
				layout.columns,
				layout.row,
				'[&_a]:[-webkit-user-drag:none] [&_img]:[-webkit-user-drag:none]',
				installing ? 'opacity-50' : disabled && 'opacity-50 grayscale',
			)
			.on('mousedown', (press) => (selects(press) ? onPress : undefined), { preventDefault: true })
			.on('click', (press) => (selects(press) ? onSelect(press.shift) : undefined))
			.children(
				h.div.class('flex min-w-0 items-center gap-4', layout.project).children(
					dragHandle &&
						GripVerticalIcon(h)
							.class('size-5 shrink-0 cursor-grab text-secondary')
							.attr('aria-hidden', 'true'),
					Checkbox(h, {
						key: `select:${key}`,
						value: selected,
						disabled,
						class: 'shrink-0',
						description: t(messages.selectProject, { project: title }),
						onClick: ({ shift }) => onSelect(shift),
					}),
					ContentSummary(h, {
						key,
						intl,
						content,
						below:
							project === undefined
								? undefined
								: [
										BulletDivider(h).class('shrink-0', layout.narrowOnly),
										h.span
											.class('flex min-w-0', layout.narrowOnly)
											.children(CompactVersion(h, key, content)),
									],
					}),
				),
				onSide !== undefined &&
					h.div.class('min-w-0').children(
						sides !== undefined &&
							EnabledFor(h, {
								key,
								intl,
								sides,
								refused: disabled ? (refused ?? '') : undefined,
								onChange: onSide,
							}),
					),
				showSide && h.div.class('min-w-0').children(OnlyFor(h, { intl, entry })),
				h.div.class('min-w-0', layout.wideOnly).children(ContentVersion(h, content)),
				h.div.class('flex shrink-0 items-center justify-end gap-2').children(
					actions.version &&
						h.div.class('flex w-9 shrink-0 items-center justify-center').children(
							row.locked
								? Tooltip(h, {
										key: `frozen:${key}`,
										text: t(messages.frozen),
										trigger: IconButton(h, {
											label: t(messages.frozen),
											type: 'quiet',
											disabled: true,
										}).children(LockIcon(h).class('size-5')),
									})
								: entry.update !== null
									? Tooltip(h, {
											key: `update:${key}`,
											text: updateLabel,
											trigger: IconButton(h, {
												label: updateLabel,
												type: 'quiet',
												color: 'green',
												interaction: 'filled',
												disabled: disabled || onUpdate === undefined,
											})
												.on('click', () => onUpdate)
												.children(DownloadIcon(h).class('size-5')),
										})
									: Tooltip(h, {
											key: `switch:${key}`,
											text: switchLabel,
											trigger: IconButton(h, { label: switchLabel, type: 'quiet', disabled })
												.on('click', () => onSwitchVersion)
												.children(ArrowLeftRightIcon(h).class('size-5')),
										}),
						),
					actions.toggle &&
						(refused === undefined
							? toggle
							: HoverTip(h, {
									key: `refused:${key}`,
									text: refused,
									labelled: false,
									trigger: toggle,
								})),
					actions.remove &&
						DeleteContentButton(h, {
							key: `remove:${key}`,
							props: { disabled, refused },
							onEmit: { Clicked: ({ immediately }) => onRemove(immediately) },
						}),
					menu !== null &&
						ActionMenu(h, {
							key: `more:${key}`,
							label: moreLabel,
							open: menu.open,
							onOpenChange: menu.onOpenChange,
							options,
							view: ({ button }) =>
								Tooltip(h, {
									key: `more-tip:${key}`,
									text: menu.open ? null : moreLabel,
									trigger: button(
										IconButton(h, { label: moreLabel, type: 'quiet', disabled }),
										disabled,
									).children(MoreVerticalIcon(h).class('size-5')),
								}),
						}),
				),
			)
	)
}

type Modifiers = Pick<Html.PointerPayload, 'shift' | 'ctrl' | 'meta'>
