import { defineMessages, type MessageDescriptor } from '@amberite/ui/composables/i18n'
import { groupingMessages } from '@amberite/ui/utils/common-messages'

import { UNGROUPED } from './content-groups.ts'
import { environmentSection, type GroupBy } from './content-view.ts'
import type { ContentSortField, EnabledForFilter, Environment, FilterKey } from './content.ts'

export const messages = defineMessages({
	failedToLoad: {
		id: 'content.page-layout.failed-to-load',
		defaultMessage: 'Failed to load content',
	},
	additionalContent: {
		id: 'content.page-layout.additional-content',
		defaultMessage: 'Additional content',
	},
	searchPlaceholder: {
		id: 'content.page-layout.search-placeholder',
		defaultMessage: 'Search {count, number} {contentType}...',
	},
	addContent: { id: 'content.page-layout.add-content', defaultMessage: 'Add content' },
	moreAddOptions: {
		id: 'content.page-layout.more-add-options',
		defaultMessage: 'More ways to add content',
	},
	uploadFiles: { id: 'button.upload-files', defaultMessage: 'Upload files' },
	updateAll: { id: 'content.page-layout.update-all', defaultMessage: 'Update all' },
	refreshing: { id: 'label.refreshing', defaultMessage: 'Refreshing...' },
	noContentFound: {
		id: 'content.page-layout.no-content-found',
		defaultMessage: 'No content found.',
	},
	noExtraContentInstalled: {
		id: 'content.page-layout.empty.no-extra-content-installed',
		defaultMessage: 'No extra content installed',
	},
	noContentInstalled: {
		id: 'content.page-layout.empty.no-content-installed',
		defaultMessage: 'No content installed',
	},
	emptyHint: {
		id: 'content.page-layout.empty.projects-hint',
		defaultMessage: 'Upload or browse for content to get started.',
	},
	browseContent: {
		id: 'content.page-layout.empty.browse-content',
		defaultMessage: 'Browse content',
	},
	noTypeInstalled: {
		id: 'content.page-layout.empty.no-type-installed',
		defaultMessage:
			'No {contentType, select, mod {mods} plugin {plugins} resourcepack {resource packs} datapack {data packs} shader {shaders} other {content}} installed',
	},
	typeHint: {
		id: 'content.page-layout.empty.type-hint',
		defaultMessage:
			'Upload or browse for {contentType, select, mod {mods} plugin {plugins} resourcepack {resource packs} datapack {data packs} shader {shaders} other {content}} to get started.',
	},
	browseType: {
		id: 'content.page-layout.empty.browse-type',
		defaultMessage:
			'Browse {contentType, select, mod {mods} plugin {plugins} resourcepack {resource packs} datapack {data packs} shader {shaders} other {content}}',
	},
	emptyGroup: {
		id: 'content.page-layout.groups.empty',
		defaultMessage: 'Drag content here to add it to this group',
	},
	deleteGroupDescription: {
		id: 'content.groups.delete-description',
		defaultMessage:
			'Content in "{name}" will become ungrouped. Nothing will be removed from your instance.',
	},
	updates: { id: 'content.metadata-filter.quick.updates', defaultMessage: 'Updates' },
	deleteHeader: { id: 'content.confirm-deletion.header', defaultMessage: 'Delete {itemType}' },
	deleteWarning: {
		id: 'content.confirm-deletion.admonition-header',
		defaultMessage: 'Deletion warning',
	},
	deleteWarningBody: {
		id: 'content.confirm-deletion.admonition-body',
		defaultMessage:
			'Deleting a mod can permanently affect your world and may cause missing content or unexpected issues when it loads again.',
	},
	deleteCount: {
		id: 'content.confirm-deletion.delete-button',
		defaultMessage: 'Delete {count, number} {itemType}',
	},
	uploaded: {
		id: 'app.instance.mods.successfully-uploaded',
		defaultMessage: 'Successfully uploaded',
	},
	uploadedOne: {
		id: 'app.instance.mods.project-was-added',
		defaultMessage: '"{name}" was added',
	},
	uploadedMany: {
		id: 'app.instance.mods.projects-were-added',
		defaultMessage: '{count, plural, one {# project was added} other {# projects were added}}',
	},
	pleaseWait: { id: 'content.page-layout.please-wait', defaultMessage: 'Please wait' },
	locked: {
		id: 'app.instance.mods.locked-content',
		defaultMessage: 'Content in locked instances cannot be changed.',
	},
	sidesFailed: {
		id: 'hosting.content.failed-to-set-enabled-for',
		defaultMessage: 'Failed to change where {name} is enabled',
	},
	toggleFailed: {
		id: 'hosting.content.failed-to-toggle',
		defaultMessage: 'Failed to enable or disable {name}',
	},
	removeFailed: {
		id: 'hosting.content.failed-to-remove',
		defaultMessage: 'Failed to remove content',
	},
	bulkRemoveFailed: {
		id: 'hosting.content.failed-to-bulk-delete',
		defaultMessage: 'Failed to delete content',
	},
	uploadFailed: {
		id: 'hosting.content.failed-to-upload',
		defaultMessage: 'Failed to upload file',
	},
})

export const sortLabels: Record<ContentSortField, MessageDescriptor> = defineMessages({
	name: { id: 'label.name', defaultMessage: 'Name' },
	author: { id: 'content.page-layout.sort.field.author', defaultMessage: 'Author' },
	updated: { id: 'content.page-layout.sort.field.updated', defaultMessage: 'Last updated' },
	added: { id: 'content.page-layout.sort.field.added', defaultMessage: 'Date added' },
})

export const groupByLabels: Record<GroupBy, MessageDescriptor> = {
	none: groupingMessages.noGrouping,
	...defineMessages({
		custom: { id: 'content.page-layout.group-by.custom', defaultMessage: 'Custom groups' },
		environment: { id: 'content.page-layout.group-by.environment', defaultMessage: 'Environment' },
	}),
}

export const environmentLabels: Record<Environment | 'unknown', MessageDescriptor> = defineMessages(
	{
		client: {
			id: 'project.settings.environment.client_only.title',
			defaultMessage: 'Client-side only',
		},
		server: {
			id: 'project.settings.environment.server_only.title',
			defaultMessage: 'Server-side only',
		},
		client_and_server: {
			id: 'project.settings.environment.client_and_server.title',
			defaultMessage: 'Client and server',
		},
		singleplayer: {
			id: 'project.settings.environment.singleplayer.title',
			defaultMessage: 'Singleplayer only',
		},
		unknown: {
			id: 'project.environment.unknown.title',
			defaultMessage: 'Unknown environment',
		},
	},
)

/** What each section that isn't one of the user's groups is called. */
export const sectionLabels = new Map<string, MessageDescriptor>([
	[UNGROUPED, groupingMessages.ungrouped],
	...(['client', 'server', 'client_and_server', 'singleplayer', 'unknown'] as const).map(
		(environment) => [environmentSection(environment), environmentLabels[environment]] as const,
	),
])

export const filterLabels: Record<FilterKey, MessageDescriptor> = defineMessages({
	environment: { id: 'content.metadata-filter.environment', defaultMessage: 'Environment' },
	enabled_for: { id: 'content.enabled-for.label', defaultMessage: 'Enabled for' },
	category: { id: 'content.metadata-filter.category', defaultMessage: 'Category' },
	state: { id: 'content.metadata-filter.state', defaultMessage: 'State' },
	updates: { id: 'content.metadata-filter.update.available', defaultMessage: 'Update available' },
	open_source: { id: 'content.metadata-filter.open-source', defaultMessage: 'Open source' },
	external: { id: 'content.metadata-filter.source.external', defaultMessage: 'External' },
	shared_content: {
		id: 'content.metadata-filter.shared-content',
		defaultMessage: 'Shared content',
	},
})

export const enabledForLabels: Record<EnabledForFilter, MessageDescriptor> = defineMessages({
	server_only: { id: 'content.enabled-for.server-only-filter', defaultMessage: 'Server-only' },
	player_only: { id: 'content.enabled-for.player-only-filter', defaultMessage: 'Player-only' },
	server_and_player: {
		id: 'content.enabled-for.server-and-player',
		defaultMessage: 'Server and player',
	},
})

export const stateLabels = defineMessages({
	enabled: { id: 'content.metadata-filter.state.enabled', defaultMessage: 'Enabled' },
	disabled: { id: 'content.metadata-filter.state.disabled', defaultMessage: 'Disabled' },
})
