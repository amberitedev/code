// Upstream's `Labrinth.Users.v3` appearance types.
export type AppearanceTheme = 'light' | 'dark' | 'oled' | 'cocoa' | 'retro'
export type AppearanceThemeSelection = AppearanceTheme | 'system'
export type ProjectLayout = 'grid' | 'rows'
export type SidebarPreferences = {
	right_aligned_search: boolean
	left_aligned_content: boolean
}

export const projectDisplayLocations = [
	'mod',
	'plugin',
	'resourcepack',
	'modpack',
	'shader',
	'datapack',
	'server',
	'user',
] as const

export type ProjectDisplayLocation = (typeof projectDisplayLocations)[number]

export function isProjectDisplayLocation(value: string): value is ProjectDisplayLocation {
	return projectDisplayLocations.some((location) => location === value)
}

export interface ProjectLayoutSetting {
	type: ProjectDisplayLocation
	layout: ProjectLayout
}

// PORT: packages/ui/src/layouts/shared/appearance-settings/providers/appearance-settings.ts decides
// how a setting is read and written. The old `AppearanceRef`, `AppearanceSetter` and
// `WritableAppearanceSetting` were Vue refs and setter callbacks.
