import { Effect, Layer, Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import type {
	AppearanceTheme,
	AppearanceThemeSelection,
	ProjectDisplayLocation,
	ProjectLayout,
	ProjectLayoutSetting,
	SidebarPreferences,
} from '../types.ts'

export const AppearanceThemeSchema = Schema.Literals(['light', 'dark', 'oled', 'cocoa', 'retro'])
export const AppearanceThemeSelectionSchema = Schema.Literals([
	'light',
	'dark',
	'oled',
	'cocoa',
	'retro',
	'system',
])
export const ProjectLayoutSchema = Schema.Literals(['grid', 'rows'])
export const ProjectDisplayLocationSchema = Schema.Literals([
	'mod',
	'plugin',
	'resourcepack',
	'modpack',
	'shader',
	'datapack',
	'server',
	'user',
])
export const SidebarPreferenceKeySchema = Schema.Literals([
	'right_aligned_search',
	'left_aligned_content',
])

/** Structural subset of upstream `Labrinth.Users.v3.LayoutPreferences`. */
export interface LayoutPreferences {
	readonly mods?: ProjectLayout
	readonly plugins?: ProjectLayout
	readonly datapacks?: ProjectLayout
	readonly shaders?: ProjectLayout
	readonly resourcepacks?: ProjectLayout
	readonly modpacks?: ProjectLayout
	readonly servers?: ProjectLayout
	readonly users?: ProjectLayout
}

/** Structural subset of upstream `Labrinth.Users.v3.PartialUserPreferences`. */
export interface PartialAppearancePreferences {
	readonly appearance?:
		| { readonly auto: true }
		| { readonly auto: false; readonly theme: AppearanceTheme }
	readonly layouts?: Partial<LayoutPreferences>
	readonly sidebars?: Partial<SidebarPreferences>
}

export const layoutPreferenceKeys: Record<ProjectDisplayLocation, keyof LayoutPreferences> = {
	mod: 'mods',
	plugin: 'plugins',
	datapack: 'datapacks',
	shader: 'shaders',
	resourcepack: 'resourcepacks',
	modpack: 'modpacks',
	server: 'servers',
	user: 'users',
}

export interface AppearanceSettingsState {
	readonly theme: {
		readonly current: AppearanceThemeSelection
		readonly options: ReadonlyArray<AppearanceThemeSelection>
		readonly system: AppearanceTheme
		readonly preferredDark: AppearanceTheme
		readonly syncAcrossDevices: boolean
		readonly syncDisabled: boolean
	}
	readonly advancedRendering: boolean
	readonly nativeDecorations?: boolean
	readonly projectLayouts?: ReadonlyArray<ProjectLayoutSetting>
	readonly externalLinksNewTab?: boolean
	readonly sidebarPreferences?: SidebarPreferences
}

const DEFAULT_STATE: AppearanceSettingsState = {
	theme: {
		current: 'dark',
		options: ['light', 'dark', 'oled', 'cocoa', 'retro', 'system'],
		system: 'dark',
		preferredDark: 'dark',
		syncAcrossDevices: false,
		syncDisabled: true,
	},
	advancedRendering: true,
}

export const appearanceSettingsStateAtom = Atom.make<AppearanceSettingsState>(DEFAULT_STATE).pipe(
	Atom.keepAlive,
)

/** Shared appearance settings snapshot (`provideAppearanceSettings` / `injectAppearanceSettings`). */
export const AppearanceSettingsStateKey = UiAtom.share(appearanceSettingsStateAtom, {
	name: 'AppearanceSettingsState',
})

export class UpdateAppearanceTheme extends Command.Service<UpdateAppearanceTheme>()(
	'ui/appearance-settings/UpdateTheme',
	{ args: { theme: AppearanceThemeSelectionSchema } },
) {}

export class UpdateAppearanceThemeSync extends Command.Service<UpdateAppearanceThemeSync>()(
	'ui/appearance-settings/UpdateThemeSync',
	{ args: { enabled: Schema.Boolean } },
) {}

export class UpdateAdvancedRendering extends Command.Service<UpdateAdvancedRendering>()(
	'ui/appearance-settings/UpdateAdvancedRendering',
	{ args: { enabled: Schema.Boolean } },
) {}

export class UpdateNativeDecorations extends Command.Service<UpdateNativeDecorations>()(
	'ui/appearance-settings/UpdateNativeDecorations',
	{ args: { enabled: Schema.Boolean } },
) {}

export class UpdateProjectLayout extends Command.Service<UpdateProjectLayout>()(
	'ui/appearance-settings/UpdateProjectLayout',
	{ args: { type: ProjectDisplayLocationSchema, layout: ProjectLayoutSchema } },
) {}

export class UpdateExternalLinksNewTab extends Command.Service<UpdateExternalLinksNewTab>()(
	'ui/appearance-settings/UpdateExternalLinksNewTab',
	{ args: { enabled: Schema.Boolean } },
) {}

export class UpdateSidebarPreference extends Command.Service<UpdateSidebarPreference>()(
	'ui/appearance-settings/UpdateSidebarPreference',
	{ args: { key: SidebarPreferenceKeySchema, enabled: Schema.Boolean } },
) {}

export interface AppearanceSettingsProviderOptions {
	readonly getState: () => AppearanceSettingsState
	readonly setTheme: (theme: AppearanceThemeSelection) => Effect.Effect<void>
	readonly setThemeSyncAcrossDevices: (enabled: boolean) => Effect.Effect<void>
	readonly setAdvancedRendering: (enabled: boolean) => Effect.Effect<void>
	readonly setNativeDecorations?: (enabled: boolean) => Effect.Effect<void>
	readonly setProjectLayout?: (
		type: ProjectDisplayLocation,
		layout: ProjectLayout,
	) => Effect.Effect<void>
	readonly setExternalLinksNewTab?: (enabled: boolean) => Effect.Effect<void>
	readonly setSidebarPreference?: (
		key: keyof SidebarPreferences,
		enabled: boolean,
	) => Effect.Effect<void>
	readonly updatePreferences: (
		preferences: PartialAppearancePreferences,
	) => Effect.Effect<unknown, unknown>
}

export interface AppearanceSettingsHandlers {
	readonly updateTheme: (theme: AppearanceThemeSelection) => Effect.Effect<void>
	readonly updateThemeSync: (enabled: boolean) => Effect.Effect<void>
	readonly updateAdvancedRendering: (enabled: boolean) => Effect.Effect<void>
	readonly updateNativeDecorations: (enabled: boolean) => Effect.Effect<void>
	readonly updateProjectLayout: (
		type: ProjectDisplayLocation,
		layout: ProjectLayout,
	) => Effect.Effect<void>
	readonly updateExternalLinksNewTab: (enabled: boolean) => Effect.Effect<void>
	readonly updateSidebarPreference: (
		key: keyof SidebarPreferences,
		enabled: boolean,
	) => Effect.Effect<void>
}

/**
 * Builds the appearance-settings write handlers with the original sync-or-disable and optimistic
 * rollback rules when remote preference sync fails.
 */
export function createAppearanceSettingsHandlers(
	options: AppearanceSettingsProviderOptions,
): AppearanceSettingsHandlers {
	const syncThemePreference = (theme: AppearanceThemeSelection) =>
		options.updatePreferences({
			appearance: theme === 'system' ? { auto: true } : { auto: false, theme },
		})

	const syncThemeOrDisable = (theme: AppearanceThemeSelection) =>
		syncThemePreference(theme).pipe(
			Effect.asVoid,
			Effect.catch(() => options.setThemeSyncAcrossDevices(false)),
		)

	const updateTheme = (theme: AppearanceThemeSelection): Effect.Effect<void> =>
		Effect.gen(function* () {
			yield* options.setTheme(theme)
			const { syncAcrossDevices, syncDisabled } = options.getState().theme
			if (!syncAcrossDevices || syncDisabled) return
			yield* syncThemeOrDisable(theme)
		})

	const updateThemeSync = (enabled: boolean): Effect.Effect<void> =>
		Effect.gen(function* () {
			if (options.getState().theme.syncDisabled) return
			yield* options.setThemeSyncAcrossDevices(enabled)
			if (enabled) {
				yield* syncThemeOrDisable(options.getState().theme.current)
			}
		})

	const updateProjectLayout = (
		type: ProjectDisplayLocation,
		layout: ProjectLayout,
	): Effect.Effect<void> =>
		Effect.gen(function* () {
			const setProjectLayout = options.setProjectLayout
			if (!setProjectLayout) return

			const previousLayout = options
				.getState()
				.projectLayouts?.find((setting) => setting.type === type)?.layout

			yield* setProjectLayout(type, layout)
			const layouts: Partial<LayoutPreferences> = { [layoutPreferenceKeys[type]]: layout }
			yield* options.updatePreferences({ layouts }).pipe(
				Effect.asVoid,
				Effect.catch(() => {
					const currentLayout = options
						.getState()
						.projectLayouts?.find((setting) => setting.type === type)?.layout
					if (previousLayout && currentLayout === layout) {
						return setProjectLayout(type, previousLayout)
					}
					return Effect.void
				}),
			)
		})

	const updateSidebarPreference = (
		key: keyof SidebarPreferences,
		enabled: boolean,
	): Effect.Effect<void> =>
		Effect.gen(function* () {
			const setSidebarPreference = options.setSidebarPreference
			if (!setSidebarPreference) return

			const previousValue = options.getState().sidebarPreferences?.[key]
			yield* setSidebarPreference(key, enabled)
			const sidebars: Partial<SidebarPreferences> = { [key]: enabled }
			yield* options.updatePreferences({ sidebars }).pipe(
				Effect.asVoid,
				Effect.catch(() => {
					if (
						previousValue !== undefined &&
						options.getState().sidebarPreferences?.[key] === enabled
					) {
						return setSidebarPreference(key, previousValue)
					}
					return Effect.void
				}),
			)
		})

	return {
		updateTheme,
		updateThemeSync,
		updateAdvancedRendering: options.setAdvancedRendering,
		updateNativeDecorations: (enabled) =>
			options.setNativeDecorations ? options.setNativeDecorations(enabled) : Effect.void,
		updateProjectLayout,
		updateExternalLinksNewTab: (enabled) =>
			options.setExternalLinksNewTab ? options.setExternalLinksNewTab(enabled) : Effect.void,
		updateSidebarPreference,
	}
}

/** Provides every appearance-settings Command layer from one provider definition. */
export function appearanceSettingsLayer(options: AppearanceSettingsProviderOptions) {
	const handlers = createAppearanceSettingsHandlers(options)
	return Layer.mergeAll(
		UpdateAppearanceTheme.toLayer(({ theme }) => handlers.updateTheme(theme)),
		UpdateAppearanceThemeSync.toLayer(({ enabled }) => handlers.updateThemeSync(enabled)),
		UpdateAdvancedRendering.toLayer(({ enabled }) => handlers.updateAdvancedRendering(enabled)),
		UpdateNativeDecorations.toLayer(({ enabled }) => handlers.updateNativeDecorations(enabled)),
		UpdateProjectLayout.toLayer(({ type, layout }) => handlers.updateProjectLayout(type, layout)),
		UpdateExternalLinksNewTab.toLayer(({ enabled }) => handlers.updateExternalLinksNewTab(enabled)),
		UpdateSidebarPreference.toLayer(({ key, enabled }) =>
			handlers.updateSidebarPreference(key, enabled),
		),
	)
}
