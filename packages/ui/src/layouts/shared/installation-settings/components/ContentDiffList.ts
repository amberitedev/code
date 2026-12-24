import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import FileCogIcon from '@modrinth/assets/icons/file-cog.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../../../composables/i18n.ts'
import { I18n } from '../../../../providers/i18n.ts'
import { ContentDiffItem } from '../types.ts'
import { isConfigurationDiff, isDependencyDiff, showsExternalWarning } from '../utils.ts'

const messages = defineMessages({
	noContentChanges: {
		id: 'content.diff-modal.no-content-changes',
		defaultMessage: 'No content changes',
	},
	fileCount: {
		id: 'content.diff-modal.file-count',
		defaultMessage: '{count, plural, one {# file} other {# files}}',
	},
	unknownProject: { id: 'content.diff-modal.unknown-project', defaultMessage: 'Unknown' },
	instanceFolder: { id: 'content.diff-modal.instance-folder', defaultMessage: 'Instance folder' },
})

const configurationDiffMessages = defineMessages({
	modpack_linked: { id: 'content.diff-modal.modpack-linked', defaultMessage: 'Linked modpack' },
	modpack_updated: { id: 'content.diff-modal.modpack-updated', defaultMessage: 'Updated modpack' },
	modpack_unlinked: {
		id: 'content.diff-modal.modpack-unlinked',
		defaultMessage: 'Unlinked modpack',
	},
	game_version_updated: {
		id: 'content.diff-modal.game-version-updated',
		defaultMessage: 'Game version',
	},
	loader_updated: { id: 'content.diff-modal.loader-updated', defaultMessage: 'Loader' },
	config_files_updated: {
		id: 'content.diff-modal.config-files-updated',
		defaultMessage: 'Config files',
	},
})

const diffTypeMessages = defineMessages({
	added: { id: 'content.diff-modal.diff-type.added', defaultMessage: 'Added (dependency)' },
	removed: { id: 'content.diff-modal.diff-type.removed', defaultMessage: 'Disabled' },
	removedDisabled: {
		id: 'content.diff-modal.diff-type.removed-disabled',
		defaultMessage: 'Removed (disabled)',
	},
	updated: { id: 'content.diff-modal.diff-type.updated', defaultMessage: 'Updated' },
})

const externalDiffTypeMessages = defineMessages({
	added: { id: 'content.diff-modal.external-diff-type.added', defaultMessage: 'Added' },
	removed: { id: 'content.diff-modal.external-diff-type.removed', defaultMessage: 'Removed' },
	updated: { id: 'content.diff-modal.external-diff-type.updated', defaultMessage: 'Updated' },
})

const typeOrder: Record<ContentDiffItem['type'], number> = {
	modpack_linked: 0,
	modpack_updated: 0,
	modpack_unlinked: 0,
	game_version_updated: 1,
	loader_updated: 2,
	added: 3,
	updated: 4,
	removed: 5,
	config_files_updated: 6,
}

const CONFIG_FOLDER_DEPTH = 2

/** How many of the config files are in each folder, the fullest first. */
const configFolders = (fileNames: ReadonlyArray<string>) => {
	const counts = new Map<string, number>()
	for (const fileName of fileNames) {
		const folder = fileName.split('/').slice(0, -1).slice(0, CONFIG_FOLDER_DEPTH).join('/')
		counts.set(folder, (counts.get(folder) ?? 0) + 1)
	}
	return [...counts]
		.map(([path, count]) => ({ path, count }))
		.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
}

const versionLabel = (
	diff: ContentDiffItem,
	external: boolean,
	t: VIntlFormatters['formatMessage'],
) => {
	if (external && diff.fileName) return diff.fileName
	if (diff.type === 'config_files_updated' && diff.fileCount !== undefined) {
		return t(messages.fileCount, { count: diff.fileCount })
	}
	if (diff.type === 'modpack_updated') return diff.newVersionName
	if (isConfigurationDiff(diff)) {
		return diff.currentVersionName && diff.newVersionName
			? `${diff.currentVersionName} → ${diff.newVersionName}`
			: (diff.newVersionName ?? diff.currentVersionName)
	}
	return diff.type === 'removed' ? diff.currentVersionName : diff.newVersionName
}

const Message = UiSchema.TaggedEnum({ ToggledFolders: {} })

/**
 * What a change to an instance's content adds, updates and removes, one row each. The config files'
 * row opens to the folders they are in.
 */
export const ContentDiffList = Html.component({
	name: 'ContentDiffList',
	props: Schema.Struct({
		diffs: Schema.Array(ContentDiffItem),
		addedLabel: Schema.optional(Schema.String),
		removedLabel: Schema.optional(Schema.String),
		showExternalWarnings: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ foldersOpen: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ foldersOpen: false }),
	update: { ToggledFolders: ($) => $.evolve({ foldersOpen: !$.model.foldersOpen }) },
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { diffs, addedLabel, removedLabel, showExternalWarnings } = h.props
		const isExternal = (diff: ContentDiffItem) => showsExternalWarning(diff, showExternalWarnings)
		const rows = diffs.toSorted(
			(a, b) =>
				Number(isExternal(b)) - Number(isExternal(a)) || typeOrder[a.type] - typeOrder[b.type],
		)
		const folders = configFolders(
			diffs.find((diff) => diff.type === 'config_files_updated')?.fileNames ?? [],
		)

		const typeLabel = (diff: ContentDiffItem) => {
			if (isExternal(diff) && isDependencyDiff(diff)) {
				return t(externalDiffTypeMessages[diff.type])
			}
			if (diff.type === 'modpack_updated') return t(diffTypeMessages.updated)
			if (diff.type === 'removed' && diff.disabled) return t(diffTypeMessages.removedDisabled)
			if (diff.type === 'added' && addedLabel) return addedLabel
			if (diff.type === 'removed' && removedLabel) return removedLabel
			return isDependencyDiff(diff)
				? t(diffTypeMessages[diff.type])
				: isConfigurationDiff(diff)
					? t(configurationDiffMessages[diff.type])
					: ''
		}

		const icon = (type: ContentDiffItem['type']) => {
			if (type === 'added' || type === 'modpack_linked') {
				return PlusIcon(h).class('relative z-[1] size-4')
			}
			if (type === 'removed' || type === 'modpack_unlinked') {
				return MinusIcon(h).class('relative z-[1] size-4 text-red')
			}
			if (type === 'config_files_updated') return FileCogIcon(h).class('relative z-[1] size-4')
			return RefreshCwIcon(h).class('relative z-[1] size-4')
		}

		const row = (diff: ContentDiffItem, index: number) => {
			const external = isExternal(diff)
			const opens = diff.type === 'config_files_updated' && folders.length > 0
			const open = opens && model.foldersOpen
			const last = index === rows.length - 1
			const version = versionLabel(diff, external, t)
			const name = diff.projectName || diff.fileName || ''
			const key = `${diff.type}:${name}:${index}`
			const rowClass = [
				'flex h-10 min-h-10 shrink-0 items-center gap-2 border-none bg-transparent p-0 text-left text-[inherit]',
				external ? '-mx-3 px-5' : 'px-2',
				opens && 'cursor-pointer rounded-lg hover:bg-surface-3',
			]
			const content = [
				h.div
					.class('relative flex w-4 shrink-0 self-stretch items-center justify-center')
					.children(
						index > 0 &&
							h.div.class('absolute left-1/2 top-0 h-3 w-px -translate-x-1/2 bg-surface-5'),
						icon(diff.type),
						(!last || open) &&
							h.div.class('absolute bottom-0 left-1/2 top-7 w-px -translate-x-1/2 bg-surface-5'),
					),
				h.div
					.class('flex min-w-0 flex-1 items-center gap-1 text-sm')
					.children(
						h.span.class('shrink-0 whitespace-nowrap text-primary').children(typeLabel(diff)),
						external && CircleAlertIcon(h).class('size-4 shrink-0 text-orange'),
						external
							? h.span
									.class('truncate font-medium text-orange')
									.children(t(messages.unknownProject))
							: (!isConfigurationDiff(diff) || diff.type === 'modpack_updated') &&
									h.span.class('truncate font-medium text-contrast').children(name),
					),
				version !== undefined &&
					version !== '' &&
					h.span
						.class(
							'ml-2 max-w-[60%] min-w-0 shrink truncate text-right text-xs',
							external ? 'text-orange' : 'text-primary',
						)
						.attr('title', version)
						.children(version),
				opens &&
					ChevronDownIcon(h).class(
						'size-4 shrink-0 text-secondary transition-transform',
						open && 'rotate-180',
					),
			]
			return [
				opens
					? h.button
							.key(key)
							.attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
							.class(...rowClass)
							.on('click', Message.ToggledFolders())
							.children(...content)
					: h.div
							.key(key)
							.class(...rowClass)
							.style(
								external
									? {
											backgroundColor: 'color-mix(in srgb, var(--color-orange) 10%, transparent)',
										}
									: {},
							)
							.children(...content),
				...(open
					? folders.map((folder, folderIndex) =>
							h.div
								.key(`folder:${folder.path}`)
								.class('flex h-8 min-h-8 shrink-0 items-center gap-2 px-2')
								.children(
									h.div
										.class('relative flex w-4 shrink-0 self-stretch justify-center')
										.children(
											h.div.class(
												'absolute left-1/2 top-0 w-px -translate-x-1/2 bg-surface-5',
												folderIndex < folders.length - 1 || !last ? 'bottom-0' : 'h-1/2',
											),
										),
									FolderIcon(h).class('size-4 shrink-0 text-secondary'),
									h.span
										.class('min-w-0 flex-1 truncate text-sm text-primary')
										.attr('title', folder.path)
										.children(folder.path || t(messages.instanceFolder)),
									h.span
										.class('shrink-0 text-xs text-secondary tabular-nums')
										.children(t(messages.fileCount, { count: folder.count })),
								),
						)
					: []),
			]
		}

		return h.div
			.class(
				'flex max-h-[272px] flex-col overflow-y-auto border-0 border-y border-solid border-surface-5 bg-surface-2 px-3 py-2',
			)
			.children(
				rows.length === 0
					? h.div
							.class('flex h-10 min-h-10 items-center gap-2 px-2')
							.children(
								h.div
									.class('flex w-4 shrink-0 items-center justify-center')
									.children(MinusIcon(h).class('size-4')),
								h.span
									.class('text-sm font-medium text-contrast')
									.children(t(messages.noContentChanges)),
							)
					: rows.flatMap(row),
			)
	},
})
