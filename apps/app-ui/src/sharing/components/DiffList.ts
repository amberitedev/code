import type { SharedInstanceUpdateDiff } from '@amberite/contracts/engine'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import FileCogIcon from '@modrinth/assets/icons/file-cog.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	noContentChanges: {
		id: 'content.diff-modal.no-content-changes',
		defaultMessage: 'No content changes',
	},
	fileCount: {
		id: 'content.diff-modal.file-count',
		defaultMessage: '{count, plural, one {# file} other {# files}}',
	},
	modpackLinked: { id: 'content.diff-modal.modpack-linked', defaultMessage: 'Linked modpack' },
	modpackUpdated: { id: 'content.diff-modal.modpack-updated', defaultMessage: 'Updated modpack' },
	modpackUnlinked: {
		id: 'content.diff-modal.modpack-unlinked',
		defaultMessage: 'Unlinked modpack',
	},
	gameVersionUpdated: {
		id: 'content.diff-modal.game-version-updated',
		defaultMessage: 'Game version',
	},
	loaderUpdated: { id: 'content.diff-modal.loader-updated', defaultMessage: 'Loader' },
	configFilesUpdated: {
		id: 'content.diff-modal.config-files-updated',
		defaultMessage: 'Config files',
	},
	removedDisabled: {
		id: 'content.diff-modal.diff-type.removed-disabled',
		defaultMessage: 'Removed (disabled)',
	},
	added: { id: 'content.diff-modal.external-diff-type.added', defaultMessage: 'Added' },
	removed: { id: 'content.diff-modal.external-diff-type.removed', defaultMessage: 'Removed' },
	updated: { id: 'content.diff-modal.external-diff-type.updated', defaultMessage: 'Updated' },
})

/** One change of a share as text: what changed, the thing it changed, and its versions. */
const describeDiff = (diff: SharedInstanceUpdateDiff, t: VIntl['formatMessage']) => {
	const name = diff.projectName ?? (diff.fileName === null ? '' : decodeURIComponent(diff.fileName))
	const versions =
		diff.currentVersionName !== null && diff.newVersionName !== null
			? `${diff.currentVersionName} → ${diff.newVersionName}`
			: (diff.newVersionName ?? diff.currentVersionName ?? '')
	switch (diff.type) {
		case 'added':
			return { label: t(messages.added), name, versions }
		case 'removed':
			return {
				label: t(diff.disabled === true ? messages.removedDisabled : messages.removed),
				name,
				versions,
			}
		case 'updated':
			return { label: t(messages.updated), name, versions }
		case 'modpack_linked':
			return { label: t(messages.modpackLinked), name, versions }
		case 'modpack_updated':
			return { label: t(messages.modpackUpdated), name, versions }
		case 'modpack_unlinked':
			return { label: t(messages.modpackUnlinked), name, versions }
		case 'game_version_updated':
			return { label: t(messages.gameVersionUpdated), name: '', versions }
		case 'loader_updated':
			return { label: t(messages.loaderUpdated), name: '', versions }
		case 'config_files_updated':
			return {
				label: t(messages.configFilesUpdated),
				name: '',
				versions: t(messages.fileCount, { count: diff.configFileCount ?? 0 }),
			}
	}
}

const icon = <M>(h: Html.H<M>, type: SharedInstanceUpdateDiff['type']) => {
	switch (type) {
		case 'added':
		case 'modpack_linked':
			return PlusIcon(h).class('size-4 shrink-0')
		case 'removed':
		case 'modpack_unlinked':
			return MinusIcon(h).class('size-4 shrink-0 text-red')
		case 'config_files_updated':
			return FileCogIcon(h).class('size-4 shrink-0')
		default:
			return RefreshCwIcon(h).class('size-4 shrink-0')
	}
}

/** The changes between two versions of a share, one row each. */
export const DiffList = <M>(
	h: Html.H<M>,
	{
		diffs,
		intl,
	}: { readonly diffs: ReadonlyArray<SharedInstanceUpdateDiff>; readonly intl: VIntl },
) =>
	h.ul
		.class(
			'm-0 flex max-h-[272px] list-none flex-col overflow-y-auto rounded-xl bg-surface-2 px-3 py-2',
		)
		.children(
			diffs.length === 0
				? h.li
						.class('flex h-10 items-center gap-2 px-2 text-sm font-medium text-contrast')
						.children(MinusIcon(h).class('size-4'), intl.formatMessage(messages.noContentChanges))
				: diffs.map((diff, index) => {
						const { label, name, versions } = describeDiff(diff, intl.formatMessage)
						return h.li
							.key(`${diff.type}:${name}:${index}`)
							.class('flex h-10 items-center gap-2 px-2 text-sm')
							.children(
								icon(h, diff.type),
								h.span.class('shrink-0 text-primary').children(label),
								name !== '' && h.span.class('truncate font-medium text-contrast').children(name),
								versions !== '' &&
									h.span
										.class('ml-auto min-w-0 shrink truncate text-right text-xs text-primary')
										.attr('title', versions)
										.children(versions),
							)
					}),
		)
