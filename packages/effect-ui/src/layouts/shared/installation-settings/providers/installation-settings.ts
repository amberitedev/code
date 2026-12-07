import { Context, type Effect } from 'effect'
import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

import type {
	ContentDiffPreview,
	GameVersionOption,
	InstallationInfoRow,
	InstallationModpackData,
	LoaderVersionEntry,
} from '../types.ts'

/** Structural subset of `Labrinth.Versions.v2.Version` used by the installation settings layout. */
export interface InstallationModpackVersion {
	readonly id: string
	readonly name: string
	readonly version_number: string
	readonly changelog?: string | null
	readonly date_published: string
	readonly version_type: string
	readonly loaders: ReadonlyArray<string>
	readonly game_versions: ReadonlyArray<string>
}

export interface InstallationUpdaterModalProps {
	readonly isApp: boolean
	readonly currentVersionId: string
	readonly projectIconUrl?: string
	readonly projectName: string
	readonly currentGameVersion: string
	readonly currentLoader: string
}

export interface ManagedModpackWarning {
	readonly admonitionHeader: string
	readonly changeVersionBody: string
	readonly unlinkBody: string
}

export interface InstallationSettingsState {
	readonly loading: boolean
	readonly installationInfo: ReadonlyArray<InstallationInfoRow>
	readonly isLinked: boolean
	/** The linked content is an App instance the server follows, not a modpack. */
	readonly isLinkedInstance?: boolean
	readonly isBusy: boolean
	readonly busyMessage?: string | null
	readonly skipNonEssentialWarnings?: boolean
	readonly modpack: InstallationModpackData | null
	readonly currentPlatform: string
	readonly currentGameVersion: string
	readonly currentLoaderVersion: string
	readonly requiresInstallation?: boolean
	readonly availablePlatforms: ReadonlyArray<string>
	readonly updaterModalProps: InstallationUpdaterModalProps
	readonly isServer: boolean
	readonly isApp: boolean
	/** When false, hides change-version and reinstall buttons in linked state (default: true). */
	readonly showModpackVersionActions?: boolean
	/** True when the linked modpack was uploaded as a local file rather than from Modrinth. */
	readonly isLocalFile?: boolean
	/** True when an external source controls the linked modpack. */
	readonly isManagedModpack?: boolean
	readonly managedModpackWarning?: ManagedModpackWarning
	readonly repairing?: boolean
	readonly reinstalling?: boolean
	readonly lockPlatform?: boolean
	readonly hideLoaderVersion?: boolean
	/** Optional externally observed editing form state (e.g. for Paper/Purpur build queries). */
	readonly editingPlatform?: string
	readonly editingGameVersion?: string
}

const DEFAULT_STATE: InstallationSettingsState = {
	loading: false,
	installationInfo: [],
	isLinked: false,
	isBusy: false,
	modpack: null,
	currentPlatform: '',
	currentGameVersion: '',
	currentLoaderVersion: '',
	availablePlatforms: [],
	updaterModalProps: {
		isApp: false,
		currentVersionId: '',
		projectName: '',
		currentGameVersion: '',
		currentLoader: '',
	},
	isServer: false,
	isApp: false,
}

export const installationSettingsStateAtom = Atom.make<InstallationSettingsState>(
	DEFAULT_STATE,
).pipe(Atom.keepAlive)

/** Shared installation-settings snapshot (`provideInstallationSettings` / `injectInstallationSettings`). */
export const InstallationSettingsStateKey = UiAtom.share(installationSettingsStateAtom, {
	name: 'InstallationSettingsState',
})

/**
 * Installation settings capability contract (`InstallationSettingsContext`).
 * Actions return Effects and version objects are typed structurally so `effect-ui` never imports
 * `@modrinth/api-client` or `client-runtime`.
 */
export interface InstallationSettingsContext<
	TVersion extends InstallationModpackVersion = InstallationModpackVersion,
> {
	readonly resolveGameVersions: (loader: string, showSnapshots: boolean) => GameVersionOption[]
	readonly resolveLoaderVersions: (loader: string, gameVersion: string) => LoaderVersionEntry[]
	readonly resolveHasSnapshots: (loader: string) => boolean

	/** Prefetch loader build lists when the user hovers a game version (e.g. Paper/Purpur). */
	readonly onGameVersionHover?: (option: GameVersionOption) => Effect.Effect<void>
	readonly onEditingPlatformChange?: (platform: string) => Effect.Effect<void>
	readonly onEditingGameVersionChange?: (gameVersion: string) => Effect.Effect<void>

	readonly save: (
		platform: string,
		gameVersion: string,
		loaderVersionId: string | null,
	) => Effect.Effect<void, unknown>
	readonly repair: Effect.Effect<void, unknown>
	readonly reinstallModpack: Effect.Effect<void, unknown>
	readonly swapModpack?: Effect.Effect<void, unknown>
	readonly unlinkModpack: Effect.Effect<void, unknown>

	readonly getCachedModpackVersions: () => ReadonlyArray<TVersion> | null
	readonly fetchModpackVersions: Effect.Effect<ReadonlyArray<TVersion>, unknown>
	readonly getVersionChangelog: (versionId: string) => Effect.Effect<TVersion | null, unknown>
	readonly onModpackVersionConfirm: (version: TVersion) => Effect.Effect<void, unknown>

	readonly afterSave?: Effect.Effect<void, unknown>
	readonly closeSettings?: Effect.Effect<void>

	/** Bulk-disable all addons on the server (used before switching loaders). */
	readonly disableAllContent?: Effect.Effect<void, unknown>
	/** Disable addons that are incompatible with the target game version. */
	readonly disableIncompatibleContent?: (targetGameVersion: string) => Effect.Effect<void, unknown>
	/** Save the installation settings without auto-resolving content. */
	readonly saveWithoutAutoFix?: (
		platform: string,
		gameVersion: string,
		loaderVersionId: string | null,
	) => Effect.Effect<void, unknown>
	readonly previewSave?: (
		platform: string,
		gameVersion: string,
		loaderVersionId: string | null,
	) => Effect.Effect<ContentDiffPreview | null, unknown>
}

export class InstallationSettings extends Context.Service<
	InstallationSettings,
	InstallationSettingsContext
>()('ui/InstallationSettings') {}
