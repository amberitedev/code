import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import GripVerticalIcon from '@modrinth/assets/icons/grip-vertical.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import type { Html } from 'effect/ui/html'

import type { ContentEntry } from '../content.ts'
import { type ContentSide, isOn, sidesOf } from '../sides.ts'
import { CompactVersion, ContentSummary, ContentVersion, summarize } from './ContentSummary.ts'
import { DeleteContentButton } from './DeleteContentButton.ts'
import { EnabledFor } from './EnabledFor.ts'

const messages = defineMessages({
	selectProject: { id: 'content.card.select-project', defaultMessage: 'Select {project}' },
	frozen: {
		id: 'content.card.frozen',
		defaultMessage: 'This project is locked to its current version until unfrozen.',
	},
	freezeContent: { id: 'app.instance.mods.freeze-content', defaultMessage: 'Freeze version' },
	unfreezeContent: { id: 'app.instance.mods.unfreeze-content', defaultMessage: 'Unfreeze version' },
})

/**
 * The columns every row and the header share: the project, its version, then the actions.
 * Inside an `@container` table narrower than the old App's 764px budget, the version folds
 * under the project instead.
 */
export const CONTENT_LAYOUT = {
	columns:
		'grid grid-cols-[minmax(0,1.2fr)_180px] @[764px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_180px] items-center gap-x-4 px-3',
	project: '',
	wideOnly: 'hidden @[764px]:flex',
	narrowOnly: '@[764px]:hidden',
	row: 'h-[74px]',
}

/** The same with Enabled for after the project. Too narrow for three columns, the project has a line to itself. */
export const SIDES_LAYOUT: typeof CONTENT_LAYOUT = {
	columns:
		'grid grid-cols-[minmax(0,1fr)_auto] @[640px]:grid-cols-[minmax(0,1.2fr)_minmax(164px,0.4fr)_180px] @[944px]:grid-cols-[minmax(0,1.2fr)_minmax(164px,0.4fr)_minmax(0,1fr)_180px] items-center gap-x-4 px-3',
	project: 'col-span-2 @[640px]:col-span-1',
	wideOnly: 'hidden @[944px]:flex',
	narrowOnly: '@[944px]:hidden',
	row: 'gap-y-2 py-3 @[640px]:h-[74px] @[640px]:py-0',
}

/**
 * One file of the content list. While the whole list is locked (`readOnly`) it can't be selected
 * or changed; a file a shared instance manages can be selected and grouped, but not changed.
 */
export const ContentRow = <M>(
	h: Html.H<M>,
	{
		entry,
		intl,
		selected,
		busy,
		readOnly,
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
		onSwitchVersion,
		onSide,
	}: {
		readonly entry: ContentEntry
		readonly intl: VIntl
		readonly selected: boolean
		readonly busy: boolean
		readonly readOnly: boolean
		readonly dragHandle: boolean
		/** Set when Modrinth knows the file, as is `versionHref`. */
		readonly projectHref: string | undefined
		readonly versionHref: string | undefined
		readonly onSelect: (range: boolean) => M
		/** Answers a press that starts a selection, so the browser doesn't select text with it. */
		readonly onPress: M
		readonly onToggle: (enabled: boolean) => M
		readonly onUpdate: M
		readonly onRemove: (immediately: boolean) => M
		readonly onFreeze: (locked: boolean) => M
		readonly onCopyLink: M
		/** Set when it can move to another version. */
		readonly onSwitchVersion: M | undefined
		/** Set in a list with the Enabled for column. */
		readonly onSide: ((side: ContentSide, enabled: boolean) => M) | undefined
	},
) => {
	const { row, title, project, version, managed } = entry
	const summary = summarize(entry)
	const layout = onSide === undefined ? CONTENT_LAYOUT : SIDES_LAYOUT
	const sides = sidesOf(entry)
	const content = {
		...summary,
		projectHref,
		versionHref,
		owner: summary.owner && {
			...summary.owner,
			href: `/user/${encodeURIComponent(summary.owner.name)}`,
		},
	}
	const key = row.path
	const disabled = busy || readOnly
	const updateLabel = intl.formatMessage(commonMessages.updateButton)
	const selects = ({ shift, ctrl, meta }: Modifiers) => !readOnly && (shift || ctrl || meta)
	const switchLabel = intl.formatMessage(commonMessages.switchVersionButton)
	return (
		h.div
			.key(key)
			.attr('role', 'row')
			// The row is what a drag picks up, not a link or picture in it.
			.class(
				layout.columns,
				layout.row,
				'[&_a]:[-webkit-user-drag:none] [&_img]:[-webkit-user-drag:none]',
				busy && 'opacity-50',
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
						disabled: readOnly,
						class: 'shrink-0',
						description: intl.formatMessage(messages.selectProject, { project: title }),
						onClick: ({ shift }) => onSelect(shift),
					}),
					ContentSummary(h, {
						key,
						intl,
						content,
						below:
							version === undefined
								? undefined
								: [
										content.owner !== undefined &&
											BulletDivider(h).class('shrink-0', layout.narrowOnly),
										CompactVersion(h, content).class(layout.narrowOnly),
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
								refused: disabled ? '' : undefined,
								onChange: onSide,
							}),
					),
				h.div.class('min-w-0', layout.wideOnly).children(ContentVersion(h, content)),
				!readOnly &&
					h.div.class('flex shrink-0 items-center justify-end gap-2').children(
						h.div.class('flex w-9 shrink-0 items-center justify-center').children(
							row.locked
								? Tooltip(h, {
										key: `frozen:${key}`,
										text: intl.formatMessage(messages.frozen),
										trigger: IconButton(h, {
											label: intl.formatMessage(messages.frozen),
											type: 'quiet',
										})
											.attr('aria-disabled', 'true')
											.children(LockIcon(h).class('size-5')),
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
												disabled,
											})
												.on('click', onUpdate)
												.children(DownloadIcon(h).class('size-5')),
										})
									: !managed &&
										onSwitchVersion !== undefined &&
										Tooltip(h, {
											key: `switch:${key}`,
											text: switchLabel,
											trigger: IconButton(h, { label: switchLabel, type: 'quiet', disabled })
												.on('click', onSwitchVersion)
												.children(ArrowLeftRightIcon(h).class('size-5')),
										}),
						),
						!managed &&
							Toggle(h, {
								key: `toggle:${key}`,
								value: isOn(entry),
								disabled,
								label: title,
								onInput: onToggle,
							}),
						!managed &&
							DeleteContentButton(h, {
								key: `remove:${key}`,
								props: { disabled },
								onEmit: { Clicked: ({ immediately }) => onRemove(immediately) },
							}),
						(!managed || project?.slug) &&
							FloatingMenu(h, {
								key: `more:${key}`,
								props: {
									label: intl.formatMessage(commonMessages.moreOptionsButton),
									align: 'end',
									closeOnClick: true,
									disabled,
									class:
										'inline-flex size-9 items-center justify-center rounded-full border-0 bg-transparent text-primary hover:bg-button-bg',
								},
								slots: {
									default: MoreVerticalIcon(h).class('size-5'),
									popper: h.div.class('flex flex-col gap-1 p-1').children(
										project?.slug &&
											MenuItem(h)
												.on('click', onCopyLink)
												.children(
													ClipboardCopyIcon(h).class('size-5'),
													intl.formatMessage(commonMessages.copyLinkButton),
												),
										!managed &&
											MenuItem(h)
												.on('click', onFreeze(!row.locked))
												.children(
													(row.locked ? LockOpenIcon : LockIcon)(h).class('size-5'),
													intl.formatMessage(
														row.locked ? messages.unfreezeContent : messages.freezeContent,
													),
												),
									),
								},
							}),
					),
			)
	)
}

type Modifiers = Pick<Html.PointerPayload, 'shift' | 'ctrl' | 'meta'>

/** A row of a dropdown's menu. */
const MenuItem = <M>(h: Html.H<M>) =>
	h.button
		.attr('type', 'button')
		.class(
			'flex w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm font-semibold text-primary hover:bg-button-bg focus-visible:bg-button-bg',
		)
