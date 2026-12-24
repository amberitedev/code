import { defineMessages } from '@amberite/ui/composables/i18n'

export const troubleshootingMessages = defineMessages({
	tabTitle: { id: 'app.settings.tabs.troubleshooting', defaultMessage: 'Troubleshooting' },
	debugInfoTitle: {
		id: 'app.settings.resource-management.debug-info.title',
		defaultMessage: 'Debug info',
	},
	exportDebugInfo: {
		id: 'app.settings.resource-management.debug-info.export',
		defaultMessage: 'Export debug info',
	},
	exportFailed: {
		id: 'app.debug-export.failed',
		defaultMessage: 'Could not export debug info',
	},
	revealFailed: {
		id: 'app.debug-export.reveal-failed',
		defaultMessage: 'Could not open the folder',
	},
})
