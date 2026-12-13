import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

export const ColorTheme = Schema.Literals(['dark', 'cocoa', 'light', 'oled', 'retro', 'system'])
export type ColorTheme = typeof ColorTheme.Type
type ActiveTheme = Exclude<ColorTheme, 'system'>

const ThemeValue = Schema.Struct({
	/** What the user picked. */
	preferred: ColorTheme,
	/** The theme on `<html>`: `preferred`, or for `system` light or cocoa as the system is. */
	active: Schema.Literals(['dark', 'cocoa', 'light', 'oled', 'retro']),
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

// The old App's key, so a theme picked there carries over in the same browser profile.
const STORAGE_KEY = 'modrinth-theme'

const isColorTheme = Schema.is(ColorTheme)

/** The theme the user last picked in this browser, else cocoa. */
export const storedTheme = (): ColorTheme => {
	try {
		const stored = localStorage.getItem(STORAGE_KEY)
		if (isColorTheme(stored)) return stored
	} catch {}
	return 'cocoa'
}

const activeOf = (preferred: ColorTheme, dark: boolean): ActiveTheme =>
	preferred !== 'system' ? preferred : dark ? 'cocoa' : 'light'

/** Puts the theme's class on `<html>`, where `variables.css` reads it, and keeps the pick. */
const ApplyTheme = Command.make(
	'ApplyTheme',
	{ args: { preferred: ColorTheme, active: ThemeValue.fields.active } },
	({ preferred, active }) =>
		Effect.sync(() => {
			const html = document.documentElement
			for (const theme of ColorTheme.literals) html.classList.remove(`${theme}-mode`)
			html.classList.add(`${active}-mode`)
			try {
				localStorage.setItem(STORAGE_KEY, preferred)
			} catch {}
			return Component.noop
		}),
)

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
		Subscription.make('system-theme', null, () =>
			Stream.callback<typeof ThemeMessage.Type>((queue) =>
				Effect.acquireRelease(
					Effect.sync(() => {
						const query = window.matchMedia('(prefers-color-scheme: dark)')
						const changed = (event: MediaQueryListEvent) =>
							Queue.offerUnsafe(queue, ThemeMessage.ChangedSystemTheme({ dark: event.matches }))
						query.addEventListener('change', changed)
						Queue.offerUnsafe(queue, ThemeMessage.ChangedSystemTheme({ dark: query.matches }))
						return () => query.removeEventListener('change', changed)
					}),
					(stop) => Effect.sync(stop),
				),
			),
		),
	],
	parts: () => ({}),
})
