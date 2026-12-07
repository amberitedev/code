import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

const THEME_OPTIONS = ['dark', 'cocoa', 'light', 'oled', 'retro', 'system'] as const
const DARK_THEMES = ['dark', 'cocoa', 'oled', 'retro'] as const

export type ColorTheme = (typeof THEME_OPTIONS)[number]
export type DarkTheme = (typeof DARK_THEMES)[number]
type ActiveTheme = Exclude<ColorTheme, 'system'>
type NativeTheme = 'light' | 'dark'

const PREFERRED_THEME_KEY = 'modrinth-theme'
const PREFERRED_DARK_THEME_KEY = 'modrinth-preferred-dark-theme'

export function isDarkTheme(theme: string): theme is DarkTheme {
	return (DARK_THEMES as readonly string[]).includes(theme)
}

function isColorTheme(theme: string): theme is ColorTheme {
	return (THEME_OPTIONS as readonly string[]).includes(theme)
}

function loadPreferredTheme(): ColorTheme {
	try {
		const stored = window.localStorage.getItem(PREFERRED_THEME_KEY)
		if (stored && isColorTheme(stored)) return stored
	} catch {
		// storage blocked or full
	}

	for (const option of THEME_OPTIONS) {
		if (option !== 'system' && document.documentElement.classList.contains(`${option}-mode`)) {
			return option
		}
	}

	return 'cocoa'
}

function loadPreferredDarkTheme(): DarkTheme {
	try {
		const stored = window.localStorage.getItem(PREFERRED_DARK_THEME_KEY)
		if (stored && isDarkTheme(stored)) return stored
	} catch {
		// storage blocked or full
	}

	return 'cocoa'
}

function store(key: string, value: string) {
	try {
		window.localStorage.setItem(key, value)
	} catch {
		// storage blocked or full
	}
}

/** What the user picked. A write is a patch of these. */
export interface ThemePreferences {
	readonly preferred: ColorTheme
	readonly preferredDark: DarkTheme
	readonly advancedRendering: boolean
	readonly syncAcrossDevices: boolean
}

export interface Theme extends ThemePreferences {
	/** The system's theme. */
	readonly native: NativeTheme
	/** The theme on `<html>`: `preferred`, or for `system` the system's light or `preferredDark`. */
	readonly active: ActiveTheme
	readonly options: typeof THEME_OPTIONS
}

const preferencesAtom = Atom.writable(
	(): ThemePreferences => {
		const preferred = loadPreferredTheme()
		store(PREFERRED_THEME_KEY, preferred)
		return {
			preferred,
			preferredDark: loadPreferredDarkTheme(),
			advancedRendering: true,
			syncAcrossDevices: false,
		}
	},
	(ctx, change: Partial<ThemePreferences>) => {
		const current = ctx.get(preferencesAtom)
		// Picking a dark theme makes it the one `system` uses in the dark.
		const preferredDark =
			change.preferred !== undefined && isDarkTheme(change.preferred)
				? change.preferred
				: (change.preferredDark ?? current.preferredDark)
		const next = { ...current, ...change, preferredDark }
		if (next.preferred !== current.preferred) store(PREFERRED_THEME_KEY, next.preferred)
		if (next.preferredDark !== current.preferredDark) {
			store(PREFERRED_DARK_THEME_KEY, next.preferredDark)
		}
		ctx.setSelf(next)
	},
).pipe(Atom.keepAlive)

const nativeAtom = Atom.make((get): NativeTheme => {
	const query = window.matchMedia('(prefers-color-scheme: dark)')
	const changed = (event: MediaQueryListEvent) => get.setSelf(event.matches ? 'dark' : 'light')
	query.addEventListener('change', changed)
	get.addFinalizer(() => query.removeEventListener('change', changed))
	return query.matches ? 'dark' : 'light'
}).pipe(Atom.keepAlive)

// PORT: packages/ui/src/utils/theme-color-transition.ts `prepareThemeColorTransition`.
const prepareThemeColorTransition = () => {}

let applied: ActiveTheme | undefined

/** Puts `theme`'s class on `<html>`, as the old `watch(active, ..., { immediate: true })` did. */
function applyActiveTheme(theme: ActiveTheme) {
	if (applied === theme) return
	if (applied) prepareThemeColorTransition()
	applied = theme

	const html = document.documentElement
	for (const option of THEME_OPTIONS) {
		html.classList.remove(`${option}-mode`)
	}
	html.classList.add(`${theme}-mode`)
}

export const themeAtom = Atom.writable(
	(get): Theme => {
		const preferences = get(preferencesAtom)
		const native = get(nativeAtom)
		const active: ActiveTheme =
			preferences.preferred !== 'system'
				? preferences.preferred
				: native === 'light'
					? 'light'
					: preferences.preferredDark
		applyActiveTheme(active)
		return { ...preferences, native, active, options: THEME_OPTIONS }
	},
	(ctx, change: Partial<ThemePreferences>) => ctx.set(preferencesAtom, change),
).pipe(Atom.keepAlive)

/**
 * The App's theme, shared: `reads: { theme: useTheme }`, and `useTheme.set({ preferred: 'oled' })`
 * where the old store assigned `theme.preferred`. Reading it keeps `<html>`'s class current.
 */
export const useTheme = UiAtom.share(themeAtom, { name: 'Theme' })

/** The change an account's synced appearance makes: `useTheme.set(applyAccountAppearance(a))`. */
export function applyAccountAppearance(appearance: {
	auto: boolean
	theme: string
}): Partial<ThemePreferences> {
	const preferredDark = isDarkTheme(appearance.theme) ? { preferredDark: appearance.theme } : {}
	if (appearance.auto) return { ...preferredDark, preferred: 'system' }
	if (isColorTheme(appearance.theme)) return { ...preferredDark, preferred: appearance.theme }
	return preferredDark
}
