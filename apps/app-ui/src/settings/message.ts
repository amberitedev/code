import { AppFolder } from '@amberite/contracts/host'
import { AppTheme, ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'

export const SettingsTab = Schema.Literals([
	'appearance',
	'features',
	'behavior',
	'language',
	'featureFlags',
	'profile',
	'social',
	'privacy',
	'cores',
	'sharing',
	'sandbox',
	'javaAndMemory',
	'window',
	'launchHooks',
	'syncing',
	'resources',
	'troubleshooting',
])
export type SettingsTab = typeof SettingsTab.Type

/** Text typed into a field that saves when it loses focus, as it parses into a setting. */
export const Draft = Schema.Literals(['jvmArgs', 'envVars'])
export type Draft = typeof Draft.Type

export const SettingsMessage = UiSchema.TaggedEnum({
	Hid: {},
	ClickedTab: { tab: Schema.String },
	ChangedClient: { settings: ClientSettings },
	ChangedShared: { settings: SharedSettings },
	PickedTheme: { theme: AppTheme },
	PickedLocale: { locale: Schema.String },
	ToggledChecklist: { shown: Schema.Boolean },
	ClickedLogo: {},
	Typed: { field: Draft, value: Schema.String },
	Committed: { field: Draft },
	SearchedFlags: { query: Schema.String },
	SearchedLanguages: { query: Schema.String },
	ClickedOpenFolder: { folder: AppFolder },
	ClickedChangeDirectory: {},
	ClickedDefaultDirectory: {},
	ClickedCancelMove: {},
	ClickedRestartToMove: {},
	ClickedExportDebugInfo: {},
	EndedExport: {},
	Failed: { title: Schema.String, detail: Schema.String },
	Done: {},
})
export type SettingsMessage = typeof SettingsMessage.Type
