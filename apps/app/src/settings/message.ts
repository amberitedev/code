import { AppFolder } from '@amberite/contracts/host'
import { AppTheme, ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'

export const SettingsTab = Schema.Literals([
	'appearance',
	'behavior',
	'archived',
	'featureFlags',
	'account',
	'privacy',
	'cores',
	'sharing',
	'sandbox',
	'launch',
	'storage',
	'troubleshooting',
])
export type SettingsTab = typeof SettingsTab.Type

/** Text typed into a field that saves when it loses focus, as it parses into a setting. */
export const Draft = Schema.Literals(['jvmArgs', 'envVars'])
export type Draft = typeof Draft.Type

/** A setting a slider sets: shown as it is dragged, saved once it rests. */
const Sliding = Schema.Literals([
	'quickInstanceCount',
	'memory',
	'maxConcurrentDownloads',
	'maxConcurrentWrites',
])
type Sliding = typeof Sliding.Type
export type SlidingValues = { readonly [Field in Sliding]?: number | undefined }

export const SettingsMessage = UiSchema.TaggedEnum({
	Hid: {},
	AfterHid: {},
	/** Picked a tab, or the setting `found` on it in the search. */
	PickedTab: { tab: Schema.String, found: Schema.optional(Schema.String) },
	ToggledAdvanced: { open: Schema.Boolean },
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
	ClickedExportDebugInfo: {},
	ClickedRefresh: {},
	Failed: { detail: Schema.String },
	Done: {},
})
export type SettingsMessage = typeof SettingsMessage.Type
