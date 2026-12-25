import { Desktop } from '@amberite/client-runtime/desktop'
import { prepareThemeColorTransition } from '@amberite/ui/utils/theme-color-transition'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

export const ColorTheme = Schema.Literals(['dark', 'cocoa', 'light', 'oled', 'retro', 'system'])
export type ColorTheme = typeof ColorTheme.Type
const DarkTheme = Schema.Literals(['dark', 'cocoa', 'oled', 'retro'])
const ActiveTheme = Schema.Literals(['light', ...DarkTheme.literals])
type ActiveTheme = typeof ActiveTheme.Type
const isDark = Schema.is(DarkTheme)

const ThemeValue = Schema.Struct({
	/** What the user picked. */
	preferred: ColorTheme,
	/** The dark theme last picked, which `system` shows while the system is dark. */
	preferredDark: DarkTheme,
	/** The theme on `<html>`: `preferred`, or for `system` what `system` shows now. */
	active: ActiveTheme,
	system: ActiveTheme,
})

const ThemeMessage = UiSchema.TaggedEnum({
	PickedTheme: { theme: ColorTheme },
	LoadedPreferredDark: { theme: DarkTheme },
	ChangedSystemTheme: { dark: Schema.Boolean },
})

/**
 * The App's theme: `reads: { theme: Theme }`, and `$.send(Theme, PickedTheme(...))` to change it.
 * @public
 */
export const Theme = Component.sharedKey({
	name: 'Theme',
	schema: ThemeValue,
	message: ThemeMessage,
	receives: ['PickedTheme'],
})
/** @public */
export const { PickedTheme } = ThemeMessage

const STORAGE_KEY = 'theme'
const DARK_STORAGE_KEY = 'preferred-dark-theme'

const themeStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, ColorTheme),
)

/** The theme the user last picked, else cocoa. */
export const storedTheme = themeStore.pipe(
	Effect.flatMap((store) => store.get(STORAGE_KEY)),
	Effect.map(Option.getOrElse((): ColorTheme => 'cocoa')),
	Effect.orElseSucceed((): ColorTheme => 'cocoa'),
)

/** The dark theme the user last picked, if any. */
const storedDarkTheme = themeStore.pipe(
	Effect.flatMap((store) => store.get(DARK_STORAGE_KEY)),
	Effect.map(Option.filter(isDark)),
	Effect.orElseSucceed(() => Option.none<typeof DarkTheme.Type>()),
)

/** The theme in the settings, which the account changes too when it syncs. */
const settingsTheme = Stream.unwrap(
	Effect.map(Desktop, (desktop) =>
		desktop.WatchClientSettings().pipe(
			Stream.map(({ theme }) => theme),
			Stream.changes,
		),
	),
).pipe(Stream.catchCause(() => Stream.empty))

const ThemeModel = Schema.Struct({
	preferred: ColorTheme,
	preferredDark: DarkTheme,
	systemDark: Schema.Boolean,
})

const systemOf = ({ systemDark, preferredDark }: typeof ThemeModel.Type): ActiveTheme =>
	systemDark ? preferredDark : 'light'

const activeOf = (model: typeof ThemeModel.Type): ActiveTheme =>
	model.preferred === 'system' ? systemOf(model) : model.preferred

/**
 * Puts the theme's class on `<html>`, where `variables.css` reads it, and keeps the pick. The colors
 * fade when it changes. Whoever mounts `ProvideTheme` provides its `layer`.
 */
export class ApplyTheme extends Command.Service<ApplyTheme>()('shell/ApplyTheme', {
	args: { preferred: ColorTheme, active: ActiveTheme },
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(themeStore, (store) => {
			let applied: ActiveTheme | null = null
			return ({ preferred, active }) => {
				if (applied !== null && applied !== active) prepareThemeColorTransition()
				applied = active
				const html = document.documentElement
				for (const theme of ColorTheme.literals) html.classList.remove(`${theme}-mode`)
				html.classList.add(`${active}-mode`)
				return store.set(STORAGE_KEY, preferred).pipe(
					Effect.andThen(isDark(preferred) ? store.set(DARK_STORAGE_KEY, preferred) : Effect.void),
					Effect.tapError((cause) => Effect.logError('Could not keep the theme', cause)),
					Effect.ignore,
				)
			}
		}),
	)
}

/** Owns the theme for everything `view` draws. It adds no element. */
export const ProvideTheme = Html.component({
	name: 'Theme',
	props: Schema.Struct({ initial: ColorTheme }),
	model: ThemeModel,
	message: ThemeMessage,
	shares: {
		key: Theme,
		value: ({ model }) => ({
			preferred: model.preferred,
			preferredDark: model.preferredDark,
			active: activeOf(model),
			system: systemOf(model),
		}),
		schema: ThemeValue,
		receives: ['PickedTheme'],
	},
}).make({
	init: ($) => {
		// The subscription reports the system's theme as soon as it starts.
		const { initial } = $.props
		const model = {
			preferred: initial,
			preferredDark: isDark(initial) ? initial : ('cocoa' as const),
			systemDark: true,
		}
		return $.set(model).run(
			ApplyTheme.make({ preferred: model.preferred, active: activeOf(model) }),
		)
	},
	update: ($, message) => {
		const model = ThemeMessage.match(message, {
			PickedTheme: ({ theme }) => ({
				...$.model,
				preferred: theme,
				...(isDark(theme) ? { preferredDark: theme } : {}),
			}),
			LoadedPreferredDark: ({ theme }) => ({ ...$.model, preferredDark: theme }),
			ChangedSystemTheme: ({ dark }) => ({ ...$.model, systemDark: dark }),
		})
		return $.set(model).run(
			ApplyTheme.make({ preferred: model.preferred, active: activeOf(model) }),
		)
	},
	subscriptions: () => [
		Subscription.make('stored-dark-theme', null, () =>
			Stream.fromEffect(storedDarkTheme).pipe(
				Stream.flatMap((stored) => Stream.fromIterable(Option.toArray(stored))),
				Stream.map((theme) => ThemeMessage.LoadedPreferredDark({ theme })),
			),
		),
		Subscription.make('settings-theme', null, () =>
			Stream.map(settingsTheme, (theme) => PickedTheme({ theme })),
		),
		HtmlSubscription.onMediaQuery('(prefers-color-scheme: dark)', (dark) =>
			ThemeMessage.ChangedSystemTheme({ dark }),
		),
	],
	parts: () => ({}),
})
