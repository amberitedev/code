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
	'resources',
	'troubleshooting',
])
export type SettingsTab = typeof SettingsTab.Type

/** Text typed into a field that saves when it loses focus, as it parses into a setting. */
export const Draft = Schema.Literals(['jvmArgs', 'envVars'])
export type Draft = typeof Draft.Type

/** A setting a slider sets: shown as it is dragged, saved once it rests. */
export const Sliding = Schema.Literals([
	'quickInstanceCount',
	'memory',
	'maxConcurrentDownloads',
	'maxConcurrentWrites',
])
export type Sliding = typeof Sliding.Type
export type SlidingValues = { readonly [Field in Sliding]?: number | undefined }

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
	Slid: { field: Sliding, value: Schema.Number },
	Rested: { field: Sliding, value: Schema.Number },
	SearchedFlags: { query: Schema.String },
	SearchedLanguages: { query: Schema.String },
	ClickedOpenFolder: { folder: AppFolder },
	ClickedCopyDirectory: { path: Schema.String },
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
