import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'

import type { GameInstance } from '../../helpers/types.ts'

// PORT: packages/ui/src/layouts/shared/content-tab/types.ts `ContentItem` and
// `ContentActionWarning`. These are the parts of them the policy reads and returns.
interface ContentItem {
	readonly source_kind?: string | null
	readonly file_path?: string
	readonly has_update: boolean
	readonly update_version_id: string | null
}

interface ContentActionWarning {
	admonitionHeader: string
	admonitionBody: string
	actionLabel: string
}

const managedSourceKinds = new Set(['shared_instance', 'modrinth_modpack', 'imported_modpack'])

/** What a shared instance's member may change in its content, and the warnings when they try. */
export function useManagedContentPolicy(instance: GameInstance, { formatMessage }: VIntl) {
	const isManagedModpack = instance.shared_instance?.role === 'member'
	const isContentLocked = instance.content_locked
	const canUnpublish = instance.shared_instance?.role === 'owner'
	const canUnlink = instance.shared_instance?.role === 'member'
	const managedModpackWarning = {
		admonitionHeader: formatMessage(messages.warningHeader),
		changeVersionBody: formatMessage(messages.changeVersionBody),
		unlinkBody: formatMessage(messages.unlinkBody),
	}

	function isManagedContent(item: ContentItem) {
		return (
			isContentLocked ||
			(isManagedModpack && !!item.source_kind && managedSourceKinds.has(item.source_kind))
		)
	}

	function canMutateContent(item: ContentItem) {
		return !isManagedContent(item)
	}

	function canUpdateContent(item: ContentItem) {
		return (
			canMutateContent(item) && !!item.file_path && !!item.has_update && !!item.update_version_id
		)
	}

	function deleteWarning(items: ReadonlyArray<ContentItem>): ContentActionWarning | null {
		if (!items.some(isManagedContent)) return null
		return {
			admonitionHeader: formatMessage(messages.warningHeader),
			admonitionBody: formatMessage(
				items.length === 1 ? messages.deleteSingleBody : messages.deleteBulkBody,
			),
			actionLabel: formatMessage(
				items.length === 1 ? messages.deleteButton : messages.deleteManyButton,
				{ count: items.length },
			),
		}
	}

	function disableWarning(items: ReadonlyArray<ContentItem>): ContentActionWarning | null {
		if (!items.some(isManagedContent)) return null
		return {
			admonitionHeader: formatMessage(messages.warningHeader),
			admonitionBody: formatMessage(
				items.length === 1 ? messages.disableSingleBody : messages.disableBulkBody,
			),
			actionLabel: formatMessage(
				items.length === 1 ? messages.disableButton : messages.disableManyButton,
				{ count: items.length },
			),
		}
	}

	return {
		isManagedModpack,
		isContentLocked,
		canUnpublish,
		canUnlink,
		managedModpackWarning,
		isManagedContent,
		canMutateContent,
		canUpdateContent,
		deleteWarning,
		disableWarning,
	}
}

const messages = defineMessages({
	warningHeader: {
		id: 'content.shared-instance.warning-header',
		defaultMessage: 'This is part of the shared instance',
	},
	changeVersionBody: {
		id: 'content.shared-instance.change-version-body',
		defaultMessage:
			'Changing the version only changes your local copy. Future shared instance updates may restore or change it again.',
	},
	unlinkBody: {
		id: 'content.shared-instance.unlink-body',
		defaultMessage:
			'Unlinking only changes your local copy. Future shared instance updates may restore or change it again.',
	},
	deleteSingleBody: {
		id: 'content.shared-instance.delete-single-body',
		defaultMessage:
			'Deleting it only changes your local copy. Future shared instance updates may restore or change it again.',
	},
	deleteBulkBody: {
		id: 'content.shared-instance.delete-bulk-body',
		defaultMessage:
			'Some selected projects are part of the shared instance. Deleting them only changes your local copy, and future shared instance updates may restore or change them again.',
	},
	deleteButton: { id: 'content.shared-instance.delete-button', defaultMessage: 'Delete anyway' },
	deleteManyButton: {
		id: 'content.shared-instance.delete-many-button',
		defaultMessage: 'Delete {count, number} projects anyway',
	},
	disableSingleBody: {
		id: 'content.shared-instance.disable-single-body',
		defaultMessage:
			'Disabling it only changes your local copy. Future shared instance updates may re-enable, restore, or change it again.',
	},
	disableBulkBody: {
		id: 'content.shared-instance.disable-bulk-body',
		defaultMessage:
			'Some selected projects are part of the shared instance. Disabling them only changes your local copy, and future shared instance updates may re-enable, restore, or change them again.',
	},
	disableButton: { id: 'content.shared-instance.disable-button', defaultMessage: 'Disable anyway' },
	disableManyButton: {
		id: 'content.shared-instance.disable-many-button',
		defaultMessage: 'Disable {count, number} projects anyway',
	},
})
