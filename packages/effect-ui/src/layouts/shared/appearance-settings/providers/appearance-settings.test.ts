import { Effect } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import type { ProjectDisplayLocation, ProjectLayout, SidebarPreferences } from '../types.ts'
import {
	type AppearanceSettingsState,
	createAppearanceSettingsHandlers,
	type PartialAppearancePreferences,
} from './appearance-settings.ts'

function setup(options?: {
	syncAcrossDevices?: boolean
	syncDisabled?: boolean
	failRemote?: boolean
}) {
	const state: {
		current: AppearanceSettingsState
		remoteCalls: PartialAppearancePreferences[]
	} = {
		current: {
			theme: {
				current: 'dark',
				options: ['light', 'dark', 'oled', 'system'],
				system: 'dark',
				preferredDark: 'dark',
				syncAcrossDevices: options?.syncAcrossDevices ?? true,
				syncDisabled: options?.syncDisabled ?? false,
			},
			advancedRendering: true,
			projectLayouts: [
				{ type: 'mod', layout: 'rows' },
				{ type: 'modpack', layout: 'grid' },
			],
			sidebarPreferences: {
				right_aligned_search: false,
				left_aligned_content: false,
			},
		},
		remoteCalls: [],
	}

	const handlers = createAppearanceSettingsHandlers({
		getState: () => state.current,
		setTheme: (theme) =>
			Effect.sync(() => {
				state.current = { ...state.current, theme: { ...state.current.theme, current: theme } }
			}),
		setThemeSyncAcrossDevices: (enabled) =>
			Effect.sync(() => {
				state.current = {
					...state.current,
					theme: { ...state.current.theme, syncAcrossDevices: enabled },
				}
			}),
		setAdvancedRendering: (enabled) =>
			Effect.sync(() => {
				state.current = { ...state.current, advancedRendering: enabled }
			}),
		setProjectLayout: (type: ProjectDisplayLocation, layout: ProjectLayout) =>
			Effect.sync(() => {
				const nextLayouts = state.current.projectLayouts?.map((entry) =>
					entry.type === type ? { ...entry, layout } : entry,
				)
				state.current = {
					...state.current,
					...(nextLayouts ? { projectLayouts: nextLayouts } : {}),
				}
			}),
		setSidebarPreference: (key: keyof SidebarPreferences, enabled: boolean) =>
			Effect.sync(() => {
				state.current = {
					...state.current,
					sidebarPreferences: {
						...state.current.sidebarPreferences!,
						[key]: enabled,
					},
				}
			}),
		updatePreferences: (patch) => {
			state.remoteCalls.push(patch)
			return options?.failRemote ? Effect.fail(new Error('network')) : Effect.void
		},
	})

	return { state, handlers }
}

describe('createAppearanceSettingsHandlers', () => {
	it('syncs theme updates when enabled, mapping system to auto: true', async () => {
		const { state, handlers } = setup({ syncAcrossDevices: true })

		await Effect.runPromise(handlers.updateTheme('oled'))
		await Effect.runPromise(handlers.updateTheme('system'))

		expect(state.current.theme.current).toBe('system')
		expect(state.remoteCalls).toEqual([
			{ appearance: { auto: false, theme: 'oled' } },
			{ appearance: { auto: true } },
		])
	})

	it('disables syncAcrossDevices when remote theme sync fails', async () => {
		const { state, handlers } = setup({ syncAcrossDevices: true, failRemote: true })

		await Effect.runPromise(handlers.updateTheme('light'))

		expect(state.current.theme.current).toBe('light')
		expect(state.current.theme.syncAcrossDevices).toBe(false)
	})

	it('skips remote sync when syncDisabled is true', async () => {
		const { state, handlers } = setup({ syncAcrossDevices: false, syncDisabled: true })

		await Effect.runPromise(handlers.updateThemeSync(true))

		expect(state.current.theme.syncAcrossDevices).toBe(false)
		expect(state.remoteCalls).toEqual([])
	})

	it('rolls back project layout and sidebar preference on remote failure', async () => {
		const { state, handlers } = setup({ failRemote: true })

		await Effect.runPromise(handlers.updateProjectLayout('mod', 'grid'))
		await Effect.runPromise(handlers.updateSidebarPreference('right_aligned_search', true))

		expect(state.remoteCalls).toEqual([
			{ layouts: { mods: 'grid' } },
			{ sidebars: { right_aligned_search: true } },
		])
		expect(state.current.projectLayouts?.find((entry) => entry.type === 'mod')?.layout).toBe('rows')
		expect(state.current.sidebarPreferences?.right_aligned_search).toBe(false)
	})
})
