import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import type { PreferencesUpdate, UserPreferences } from '@amberite/contracts/backend'
import type { ClientSettings } from '@amberite/contracts/settings'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

type Behavior = UserPreferences['behavior']

/** Each synced behavior preference, and the client setting it follows on this device. */
const behaviorFields = {
	minimizeApp: 'hideOnProcessStart',
	refocusOnGameClose: 'refocusOnGameClose',
	hideRightSidebar: 'toggleSidebar',
	compactInstanceCards: 'compactInstanceCards',
	showPlayTime: 'showPlayTime',
	hideNametag: 'hideNametagSkinsPage',
	warnOnUnknownModpacks: 'warnOnUnknownModpacks',
	skipNonEssentialWarnings: 'skipNonEssentialWarnings',
} as const satisfies Partial<Record<keyof Behavior, keyof ClientSettings>>

const featureFields = {
	showJumpIn: 'showJumpIn',
	showFilesTabInInstances: 'showFilesTabInInstances',
	showWorldsTabInInstances: 'showWorldsTabInInstances',
	showScreenshotsTabInInstances: 'showScreenshotsTabInInstances',
	showSkinSelectorInSidebar: 'showSkinSelectorInSidebar',
} as const satisfies Partial<Record<keyof Behavior, keyof ClientSettings>>

type Fields = typeof behaviorFields | typeof featureFields

type SyncFlag = 'syncThemeAcrossDevices' | 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices'

const appearanceOf = (theme: ClientSettings['theme']) =>
	theme === 'system' ? { auto: true } : { auto: false, theme }

/** Of `fields`, the preferences whose setting differs between `prev` and `next`, or all of them. */
const changedBehavior = (
	fields: Fields,
	next: ClientSettings,
	prev: ClientSettings | null,
): Partial<Behavior> =>
	Object.fromEntries(
		Object.entries(fields)
			.filter(([, setting]) => prev === null || prev[setting] !== next[setting])
			.map(([preference, setting]) => [preference, next[setting]]),
	)

/**
 * What to write to the account when this device's settings go from `prev` to `next`: each change
 * in a group this device syncs, and a whole group when its sync turns on. The language always
 * syncs, as it did in the old App.
 */
export const preferencesUpdate = (
	prev: ClientSettings,
	next: ClientSettings,
): PreferencesUpdate | null => {
	const since = (flag: SyncFlag) => (prev[flag] ? prev : null)
	const behavior = {
		...(next.syncBehaviorAcrossDevices
			? changedBehavior(behaviorFields, next, since('syncBehaviorAcrossDevices'))
			: {}),
		...(next.syncFeaturesAcrossDevices
			? changedBehavior(featureFields, next, since('syncFeaturesAcrossDevices'))
			: {}),
	}
	const update: PreferencesUpdate = {
		...(next.syncThemeAcrossDevices && (!prev.syncThemeAcrossDevices || prev.theme !== next.theme)
			? { appearance: appearanceOf(next.theme) }
			: {}),
		...(Object.keys(behavior).length > 0 ? { behavior } : {}),
		...(prev.locale === next.locale ? {} : { localization: { locale: next.locale } }),
	}
	return Object.keys(update).length > 0 ? update : null
}

const fromBehavior = (fields: Fields, behavior: Behavior): Partial<ClientSettings> =>
	Object.fromEntries(
		Object.entries(fields).map(([preference, setting]) => [
			setting,
			behavior[preference as keyof Behavior],
		]),
	)

/** This device's settings after taking the account's preferences for each group it syncs. */
export const withPreferences = (
	client: ClientSettings,
	preferences: UserPreferences,
): ClientSettings => ({
	...client,
	...(client.syncThemeAcrossDevices
		? { theme: preferences.appearance.auto ? 'system' : preferences.appearance.theme }
		: {}),
	...(client.syncBehaviorAcrossDevices ? fromBehavior(behaviorFields, preferences.behavior) : {}),
	...(client.syncFeaturesAcrossDevices ? fromBehavior(featureFields, preferences.behavior) : {}),
	locale: preferences.localization.locale,
})

const changed = (a: ClientSettings, b: ClientSettings) =>
	(Object.keys(a) as ReadonlyArray<keyof ClientSettings>).some((key) => a[key] !== b[key])

/**
 * Keeps the signed-in account's preferences and this device's settings in step: one read when the
 * account signs in, then one write per change. It emits each write that failed.
 */
export const syncPreferences = (userId: string) =>
	Stream.unwrap(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const backend = yield* Backend
			const local = yield* desktop.GetClientSettings()
			const synced = yield* backend.GetPreferences({ id: userId }).pipe(
				Effect.map((preferences) => withPreferences(local, preferences)),
				Effect.tapError((error) => Effect.logWarning('Could not read synced settings', error)),
				Effect.orElseSucceed(() => local),
			)
			if (changed(local, synced)) yield* desktop.SetClientSettings({ settings: synced })
			return desktop.WatchClientSettings().pipe(
				Stream.mapAccum(
					() => synced,
					(prev, next) => {
						const update = preferencesUpdate(prev, next)
						return [next, update === null ? [] : [update]] as const
					},
				),
				Stream.mapEffect((update) =>
					backend.EditPreferences({ id: userId, ...update }).pipe(
						Effect.as(false),
						Effect.tapError((error) => Effect.logWarning('Could not sync settings', error)),
						Effect.orElseSucceed(() => true),
					),
				),
				Stream.filter((failed) => failed),
			)
		}),
	).pipe(
		Stream.catchCause((cause) =>
			Stream.fromEffect(Effect.logWarning('Stopped syncing settings', cause)).pipe(Stream.drain),
		),
	)
