import { Desktop } from '@amberite/client-runtime/desktop'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

/** Where the old App kept the advanced exclusions a user picked, so each Browse opens with them. */
const PREFS_KEY = 'modrinth-advanced-exclusion-filters'

const Prefs = Schema.fromJsonString(Schema.Array(Schema.String))
const decodePrefs = Schema.decodeOption(Prefs)
const encodePrefs = Schema.encodeOption(Prefs)

/** The advanced exclusions saved on this computer. */
export const readAdvancedPrefs = (): ReadonlyArray<string> => {
	try {
		return Option.getOrElse(
			decodePrefs(globalThis.localStorage.getItem(PREFS_KEY) ?? '[]'),
			() => [],
		)
	} catch {
		return []
	}
}

/**
 * Saves the exclusions picked on a page. What the page does not offer (another project type's) stays
 * saved, and what it offers follows the picks.
 */
export class SaveAdvancedPrefs extends Command.Service<SaveAdvancedPrefs>()(
	'browse/SaveAdvancedPrefs',
	{ args: { selected: Schema.Array(Schema.String), offered: Schema.Array(Schema.String) } },
) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ selected, offered }) =>
			Effect.sync(() => {
				const next = [
					...new Set([
						...readAdvancedPrefs().filter((id) => !offered.includes(id) || selected.includes(id)),
						...selected,
					]),
				].sort((a, b) => a.localeCompare(b))
				try {
					Option.map(encodePrefs(next), (saved) =>
						globalThis.localStorage.setItem(PREFS_KEY, saved),
					)
				} catch {
					// Storage is full or off: the picks still apply to this page.
				}
			}),
		),
	)
}

/** Keeps a Browse setting in the settings, read fresh so no other change is lost. */
export class SaveBrowseSetting extends Command.Service<SaveBrowseSetting>()(
	'browse/SaveBrowseSetting',
	{
		args: {
			key: Schema.Literals([
				'advancedFiltersCollapsed',
				'dismissedPhotosensitivityFilterWarning',
				'hideInstalledModpacks',
			]),
			value: Schema.Boolean,
		},
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ key, value }) =>
					Effect.flatMap(desktop.GetClientSettings(), (settings) =>
						desktop.SetClientSettings({ settings: { ...settings, [key]: value } }),
					).pipe(Effect.ignore),
		),
	)
}

export const BrowseSettingsLayer = Layer.mergeAll(SaveAdvancedPrefs.layer, SaveBrowseSetting.layer)
