import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export const DEFAULT_FEATURE_FLAGS = {
	project_background: false,
	page_path: false,
	server_project_qa: false,
	show_version_environment_column: false,
	server_ram_as_bytes_always_on: false,
	always_show_app_controls: false,
	pride_fundraiser: true,
	i18n_debug: false,
	localhost_sign_in: false,
	connected_submenus: false,
	sandbox_install_ctas: false,
}

export type FeatureFlag = keyof typeof DEFAULT_FEATURE_FLAGS
type FeatureFlags = Record<FeatureFlag, boolean>

const DEFAULT_APP_SETTINGS = {
	showJumpIn: true,
	alwaysShowCopyDetails: false,
	hideInstalledModpacks: false,
	advancedFiltersCollapsed: true,
	dismissedPhotosensitivityFilterWarning: false,
	friendsActiveCollapsed: false,
	friendsOnlineCollapsed: false,
	friendsOfflineCollapsed: true,
	friendsPendingCollapsed: true,
	refocusOnGameClose: false,
	compactInstanceCards: false,
	showPlayTime: true,
	warnOnUnknownModpacks: true,
	skipNonEssentialWarnings: false,
	syncBehaviorAcrossDevices: false,
	syncFeaturesAcrossDevices: false,
	hideNametagSkinsPage: false,
	toggleSidebar: false,
	showFilesTabInInstances: true,
	showWorldsTabInInstances: true,
	showScreenshotsTabInInstances: false,
	showSkinSelectorInSidebar: true,
	nativeDecorations: false,
	devMode: false,
}

export type AppSettings = typeof DEFAULT_APP_SETTINGS & { readonly featureFlags: FeatureFlags }

/** A write: the settings it changes. Its `featureFlags` change only the flags it names. */
export type AppSettingsChange = Partial<typeof DEFAULT_APP_SETTINGS> & {
	readonly featureFlags?: Partial<FeatureFlags>
}

export function getFeatureFlag(settings: AppSettings, key: FeatureFlag): boolean {
	return settings.featureFlags[key] ?? DEFAULT_FEATURE_FLAGS[key]
}

const state = Atom.make<AppSettings>({
	...DEFAULT_APP_SETTINGS,
	featureFlags: { ...DEFAULT_FEATURE_FLAGS },
}).pipe(Atom.keepAlive)

export const appSettingsAtom = Atom.writable(
	(get) => get(state),
	(ctx, { featureFlags, ...change }: AppSettingsChange) => {
		const current = ctx.get(state)
		ctx.set(state, {
			...current,
			...change,
			featureFlags: { ...current.featureFlags, ...featureFlags },
		})
	},
).pipe(Atom.keepAlive)

/**
 * The App's settings, shared: `reads: { settings: useAppSettings }`, then
 * `getFeatureFlag(h.reads.settings, 'page_path')`. Writing merges, so
 * `useAppSettings.set({ showJumpIn: false })` changes one setting, and
 * `setBehaviorSyncAcrossDevices(true)` is `useAppSettings.set({ syncBehaviorAcrossDevices: true })`.
 */
export const useAppSettings = UiAtom.share(appSettingsAtom, { name: 'AppSettings' })
