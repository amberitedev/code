import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import type { PreferencesUpdate, UserPreferences } from '@amberite/contracts/backend'
import type { ClientSettings } from '@amberite/contracts/settings'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Result from 'effect/Result'
import * as Stream from 'effect/Stream'

type Behavior = UserPreferences['behavior']
type SyncFlag = 'syncThemeAcrossDevices' | 'syncBehaviorAcrossDevices' | 'syncFeaturesAcrossDevices'
type SettingOf<Value> = {
	[Key in keyof ClientSettings]: ClientSettings[Key] extends Value ? Key : never
}[keyof ClientSettings]

/** One synced setting: the toggle that syncs it (none: it always syncs), and how the account keeps it. */
interface Field {
	readonly flag: SyncFlag | null
	/** The account's choice, as this device's settings. Null: the account never chose. */
	readonly chosen: (chosen: PreferencesUpdate) => Partial<ClientSettings> | null
	readonly stored: (client: ClientSettings) => PreferencesUpdate
	readonly differs: (a: ClientSettings, b: ClientSettings) => boolean
}

const behaviorField = <Preference extends keyof Behavior>(
	flag: SyncFlag,
	preference: Preference,
	setting: SettingOf<Behavior[Preference]>,
): Field => ({
	flag,
	chosen: ({ behavior }) =>
		behavior?.[preference] === undefined ? null : { [setting]: behavior[preference] },
	stored: (client) => ({ behavior: { [preference]: client[setting] } }),
	differs: (a, b) => a[setting] !== b[setting],
})

const behavior = (preference: keyof Behavior & SettingOf<boolean>) =>
	behaviorField('syncBehaviorAcrossDevices', preference, preference)
const feature = (preference: keyof Behavior & SettingOf<boolean>) =>
	behaviorField('syncFeaturesAcrossDevices', preference, preference)

/** What the old App synced. The language always syncs; the rest follow their group's toggle. */
const fields: ReadonlyArray<Field> = [
	{
		flag: 'syncThemeAcrossDevices',
		chosen: ({ appearance }) =>
			appearance?.auto
				? { theme: 'system' }
				: appearance?.theme === undefined
					? null
					: { theme: appearance.theme },
		stored: ({ theme }) => ({
			appearance: theme === 'system' ? { auto: true } : { auto: false, theme },
		}),
		differs: (a, b) => a.theme !== b.theme,
	},
	behaviorField('syncBehaviorAcrossDevices', 'minimizeApp', 'hideOnProcessStart'),
	behavior('refocusOnGameClose'),
	behaviorField('syncBehaviorAcrossDevices', 'hideRightSidebar', 'toggleSidebar'),
	behavior('compactInstanceCards'),
	behavior('showPlayTime'),
	behaviorField('syncBehaviorAcrossDevices', 'hideNametag', 'hideNametagSkinsPage'),
	behavior('warnOnUnknownModpacks'),
	behavior('skipNonEssentialWarnings'),
	feature('showJumpIn'),
	feature('showFilesTabInInstances'),
	feature('showWorldsTabInInstances'),
	feature('showScreenshotsTabInInstances'),
	feature('showSkinSelectorInSidebar'),
	behaviorField('syncFeaturesAcrossDevices', 'quickInstanceCount', 'quickInstanceCount'),
	{
		flag: null,
		chosen: ({ localization }) =>
			localization?.locale === undefined ? null : { locale: localization.locale },
		stored: ({ locale }) => ({ localization: { locale } }),
		differs: (a, b) => a.locale !== b.locale,
	},
]

const syncs = (client: ClientSettings, field: Field) => field.flag === null || client[field.flag]

/** One write of every piece, or null when there is nothing to write. */
const combine = (pieces: ReadonlyArray<PreferencesUpdate>): PreferencesUpdate | null =>
	pieces.length === 0
		? null
		: pieces.reduce((all, piece) => ({
				...all,
				...(piece.appearance && { appearance: { ...all.appearance, ...piece.appearance } }),
				...(piece.behavior && { behavior: { ...all.behavior, ...piece.behavior } }),
				...(piece.localization && {
					localization: { ...all.localization, ...piece.localization },
				}),
			}))

/**
 * What to write to the account when this device's settings go from `prev` to `next`: each synced
 * setting that changed, and all of a group when its toggle turns on.
 */
export const preferencesUpdate = (prev: ClientSettings, next: ClientSettings) =>
	combine(
		fields
			.filter((field) => syncs(next, field) && (!syncs(prev, field) || field.differs(prev, next)))
			.map((field) => field.stored(next)),
	)

/**
 * At sign-in: this device takes each synced setting the account chose, and the account saves this
 * device's value for each it never chose.
 */
export const fromAccount = (local: ClientSettings, chosen: PreferencesUpdate) => {
	const synced = fields.filter((field) => syncs(local, field))
	return {
		settings: synced.reduce((settings, field) => ({ ...settings, ...field.chosen(chosen) }), local),
		unchosen: combine(
			synced.filter((field) => field.chosen(chosen) === null).map((field) => field.stored(local)),
		),
	}
}

const changed = (a: ClientSettings, b: ClientSettings) =>
	(Object.keys(a) as ReadonlyArray<keyof ClientSettings>).some((key) => a[key] !== b[key])

/**
 * Keeps the signed-in account's preferences and this device's settings in step: the account's at
 * sign-in, then one write per change. It emits each write that failed.
 */
export const syncPreferences = (userId: string) =>
	Stream.unwrap(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const backend = yield* Backend
			const write = (update: PreferencesUpdate) =>
				backend.EditPreferences({ id: userId, ...update }).pipe(
					Effect.as(false),
					Effect.tapError((error) => Effect.logWarning('Could not sync settings', error)),
					Effect.orElseSucceed(() => true),
				)
			const local = yield* desktop.GetClientSettings()
			// The account as the backend had it at sign-in, or null when it was not reached.
			const chosen = yield* desktop.WatchAccount().pipe(
				Stream.filterMap((state) =>
					state._tag === 'Unreachable' && state.userId === userId
						? Result.succeed(null)
						: state._tag === 'Known' && state.user.id === userId
							? Result.succeed(state.preferences)
							: Result.failVoid,
				),
				Stream.runHead,
				Effect.map(Option.getOrNull),
			)
			const account =
				chosen === null ? { settings: local, unchosen: null } : fromAccount(local, chosen)
			const failed = account.unchosen === null ? false : yield* write(account.unchosen)
			if (changed(local, account.settings))
				yield* desktop.SetClientSettings({ settings: account.settings })
			return Stream.concat(
				failed ? Stream.make(true) : Stream.empty,
				desktop.WatchClientSettings().pipe(
					Stream.mapAccum(
						() => account.settings,
						(prev, next) => {
							const update = preferencesUpdate(prev, next)
							return [next, update === null ? [] : [update]] as const
						},
					),
					Stream.mapEffect(write),
					Stream.filter((failed) => failed),
				),
			)
		}),
	).pipe(
		Stream.catchCause((cause) =>
			Stream.fromEffect(Effect.logWarning('Stopped syncing settings', cause)).pipe(Stream.drain),
		),
	)
