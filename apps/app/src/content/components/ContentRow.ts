import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import GripVerticalIcon from '@modrinth/assets/icons/grip-vertical.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import type { Html } from 'effect/ui/html'

import type { ContentEntry } from '../content.ts'

const messages = defineMessages({
	selectProject: { id: 'content.card.select-project', defaultMessage: 'Select {project}' },
	uploaded: { id: 'content.card.uploaded-file', defaultMessage: 'Uploaded file' },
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
export const CONTENT_COLUMNS =
	'grid grid-cols-[minmax(0,1.2fr)_180px] @[764px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_180px] items-center gap-x-4 px-3'
export const WIDE_ONLY = 'hidden @[764px]:flex'
const NARROW_ONLY = '@[764px]:hidden'

/**
 * One file of the content list. While the whole list is locked (`readOnly`) it shows no actions and
 * can't be selected. A file a shared instance manages can be selected and grouped, but not changed.
 * `projectHref` and `versionHref` link the names when Modrinth knows the file, and
 * `onSwitchVersion` is there when it can move to another version.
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
	}: {
		readonly entry: ContentEntry
		readonly intl: VIntl
		readonly selected: boolean
		readonly busy: boolean
		readonly readOnly: boolean
		readonly dragHandle: boolean
		readonly projectHref: string | undefined
		readonly versionHref: string | undefined
		readonly onSelect: (range: boolean) => M
		/** Answers a press that starts a selection, so the browser doesn't select text with it. */
		readonly onPress: M
		readonly onToggle: (enabled: boolean) => M
		readonly onUpdate: M
		readonly onRemove: M
		readonly onFreeze: (locked: boolean) => M
		readonly onCopyLink: M
		readonly onSwitchVersion: M | undefined
	},
) => {
	const { row, title, project, version, owner, managed } = entry
	const key = row.path
	const disabled = busy || readOnly
	const updateLabel = intl.formatMessage(commonMessages.updateButton)
	const selects = ({ shift, ctrl, meta }: Modifiers) => !readOnly && (shift || ctrl || meta)
	const switchLabel = intl.formatMessage(commonMessages.switchVersionButton)
	const deleteLabel = intl.formatMessage(commonMessages.deleteLabel)
	const TypeIcon = getProjectTypeIcon(entry.type)
	const typeLabel = intl.formatMessage(getProjectTypeTitleMessage(entry.type), { count: 1 })
	// Handles its own click, so a Ctrl-click opens it rather than selecting the row.
	const link = (href: string) => h.a.attr('href', href).on('click', () => undefined)
	const name = [
		TypeIcon(h).class('mx-0.5 size-5 shrink-0 text-icon').attr('aria-hidden', 'true'),
		h.span.class('sr-only').children(`${typeLabel}: `),
		h.span.class('min-w-0 truncate').children(title),
	]

	return (
		h.div
			.key(key)
			.attr('role', 'row')
			// The row is what a drag picks up, not a link or picture in it.
			.class(
				CONTENT_COLUMNS,
				'h-[74px] [&_a]:[-webkit-user-drag:none] [&_img]:[-webkit-user-drag:none]',
				busy && 'opacity-50',
			)
			.on('mousedown', (press) => (selects(press) ? onPress : undefined), { preventDefault: true })
			.on('click', (press) => (selects(press) ? onSelect(press.shift) : undefined))
			.children(
				h.div.class('flex min-w-0 items-center gap-4').children(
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
					h.div
						.class(
							'flex min-w-0 items-center gap-3 transition-[filter,opacity] duration-200',
							!row.enabled && 'opacity-50 grayscale',
						)
						.children(
							Avatar(h, {
								key: `icon:${key}`,
								props: {
									src: project?.iconUrl ?? null,
									alt: title,
									size: '3rem',
									tintBy: project?.id ?? row.file_name,
									noShadow: true,
									class: 'rounded-2xl',
								},
							}),
							h.div.class('flex min-w-0 flex-col gap-0.5').children(
								h.div.class('flex min-w-0 items-center gap-1').children(
									projectHref === undefined
										? h.span
												.class(
													'inline-flex min-w-0 items-center gap-1 font-semibold leading-6 text-contrast',
												)
												.children(...name)
										: link(projectHref)
												.class(
													'inline-flex min-w-0 items-center gap-1 font-semibold leading-6 text-contrast hover:underline',
												)
												.children(...name),
								),
								h.div
									.class('flex min-w-0 items-center gap-1 text-sm leading-5 text-secondary')
									.children(
										owner !== undefined
											? link(`/user/${encodeURIComponent(owner.user.username)}`)
													.class('flex min-w-0 items-center gap-1 hover:underline')
													.children(
														Avatar(h, {
															key: `owner:${key}`,
															props: {
																src: owner.user.avatarUrl ?? null,
																alt: owner.user.username,
																size: '1.5rem',
																circle: true,
																noShadow: true,
															},
														}),
														h.span.class('truncate').children(owner.user.username),
													)
											: project === undefined &&
													h.span
														.class('flex items-center gap-1')
														.children(
															UploadIcon(h).class('mx-1 size-4 shrink-0'),
															intl.formatMessage(messages.uploaded),
														),
										version !== undefined && [
											BulletDivider(h).class('shrink-0', NARROW_ONLY),
											(versionHref === undefined
												? h.span
												: link(versionHref).class('hover:underline')
											)
												.class('min-w-0 truncate', NARROW_ONLY)
												.children(version.versionNumber),
										],
									),
							),
						),
				),
				h.div
					.class('min-w-0 flex-col gap-0.5', WIDE_ONLY, !row.enabled && 'opacity-50 grayscale')
					.children(
						version !== undefined &&
							(versionHref === undefined
								? h.span.class('truncate font-semibold leading-6 text-contrast')
								: link(versionHref).class(
										'truncate font-semibold leading-6 text-contrast hover:underline',
									)
							).children(version.versionNumber),
						h.span
							.class('truncate leading-6 text-secondary')
							.attr('title', row.file_name)
							.children(row.file_name),
					),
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
								value: row.enabled,
								disabled,
								label: title,
								onInput: onToggle,
							}),
						!managed &&
							Tooltip(h, {
								key: `remove:${key}`,
								text: deleteLabel,
								trigger: IconButton(h, { label: deleteLabel, type: 'quiet', disabled })
									.on('click', onRemove)
									.children(TrashIcon(h).class('size-5 text-secondary')),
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
export const MenuItem = <M>(h: Html.H<M>) =>
	h.button
		.attr('type', 'button')
		.class(
			'flex w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm font-semibold text-primary hover:bg-button-bg focus-visible:bg-button-bg',
		)
