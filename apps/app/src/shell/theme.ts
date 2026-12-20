import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

export const ColorTheme = Schema.Literals(['dark', 'cocoa', 'light', 'oled', 'retro', 'system'])
export type ColorTheme = typeof ColorTheme.Type
type ActiveTheme = Exclude<ColorTheme, 'system'>

const ThemeValue = Schema.Struct({
	/** What the user picked. */
	preferred: ColorTheme,
	/** The theme on `<html>`: `preferred`, or for `system` light or cocoa as the system is. */
	active: Schema.Literals(['dark', 'cocoa', 'light', 'oled', 'retro']),
	/** What `system` shows now: light, or cocoa while the system is dark. */
	system: Schema.Literals(['light', 'cocoa']),
})

const ThemeMessage = UiSchema.TaggedEnum({
	PickedTheme: { theme: ColorTheme },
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

const themeStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, ColorTheme),
)

/** The theme the user last picked, else cocoa. */
export const storedTheme = themeStore.pipe(
	Effect.flatMap((store) => store.get(STORAGE_KEY)),
	Effect.map(Option.getOrElse((): ColorTheme => 'cocoa')),
	Effect.orElseSucceed((): ColorTheme => 'cocoa'),
)

const systemOf = (dark: boolean): 'cocoa' | 'light' => (dark ? 'cocoa' : 'light')

const activeOf = (preferred: ColorTheme, dark: boolean): ActiveTheme =>
	preferred !== 'system' ? preferred : systemOf(dark)

/**
 * Puts the theme's class on `<html>`, where `variables.css` reads it, and keeps the pick. Whoever
 * mounts `ProvideTheme` provides its `layer`.
 */
export class ApplyTheme extends Command.Service<ApplyTheme>()('shell/ApplyTheme', {
	args: { preferred: ColorTheme, active: ThemeValue.fields.active },
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(themeStore, (store) => ({ preferred, active }) => {
			const html = document.documentElement
			for (const theme of ColorTheme.literals) html.classList.remove(`${theme}-mode`)
			html.classList.add(`${active}-mode`)
			return store.set(STORAGE_KEY, preferred).pipe(
				Effect.tapError((cause) => Effect.logError('Could not keep the theme', cause)),
				Effect.ignore,
			)
		}),
	)
}

/** Owns the theme for everything `view` draws. It adds no element. */
export const ProvideTheme = Html.component({
	name: 'Theme',
	props: Schema.Struct({ initial: ColorTheme }),
	model: Schema.Struct({ preferred: ColorTheme, systemDark: Schema.Boolean }),
	message: ThemeMessage,
	shares: {
		key: Theme,
		value: ({ model }) => ({
			preferred: model.preferred,
			active: activeOf(model.preferred, model.systemDark),
			system: systemOf(model.systemDark),
		}),
		schema: ThemeValue,
		receives: ['PickedTheme'],
	},
}).make({
	init: ($) => {
		// The subscription reports the system's theme as soon as it starts.
		const model = { preferred: $.props.initial, systemDark: true }
		return $.set(model).run(
			ApplyTheme.make({
				preferred: model.preferred,
				active: activeOf(model.preferred, model.systemDark),
			}),
		)
	},
	update: ($, message) => {
		const model = ThemeMessage.match(message, {
			PickedTheme: ({ theme }) => ({ ...$.model, preferred: theme }),
			ChangedSystemTheme: ({ dark }) => ({ ...$.model, systemDark: dark }),
		})
		return $.set(model).run(
			ApplyTheme.make({
				preferred: model.preferred,
				active: activeOf(model.preferred, model.systemDark),
			}),
		)
	},
	subscriptions: () => [
		HtmlSubscription.onMediaQuery('(prefers-color-scheme: dark)', (dark) =>
			ThemeMessage.ChangedSystemTheme({ dark }),
		),
	],
	parts: () => ({}),
})
