/**
 * Settings, in sections: what a launch uses (shared), what only the App has (client), and what
 * only a Core has (server). Each section has one get, one set and one watch, which sends the
 * section now and again after each change.
 */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { Hooks, MemorySettings, SandboxMode, WindowSize } from './engine/instances'
import { Forbidden, hostPath, Num, Remote, SessionEnded } from './engine/shared'

/** How every launch starts, unless an instance says otherwise. */
export const SharedSettings = Schema.Struct({
	memory: MemorySettings,
	jvmArgs: Schema.Array(Schema.String),
	envVars: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
	hooks: Hooks,
})
export type SharedSettings = typeof SharedSettings.Type

export const AppTheme = Schema.Literals(['dark', 'light', 'oled', 'cocoa', 'retro', 'system'])
export type AppTheme = typeof AppTheme.Type

export const DefaultPage = Schema.Literals(['home', 'library'])
export type DefaultPage = typeof DefaultPage.Type

/** When instances run inside the sandbox, and what it lets them reach. */
export const SandboxSettings = Schema.Struct({
	mode: SandboxMode,
	allowNetwork: Schema.Boolean,
	allowDownloads: Schema.Boolean,
	allowDocuments: Schema.Boolean,
	extraPaths: Schema.Array(hostPath()),
})
export type SandboxSettings = typeof SandboxSettings.Type

/** What only the App has: its look, its behavior, and the game window. */
/** The most recent instances the nav rail shows. */
export const QUICK_INSTANCES_MAX = 20

export const ClientSettings = Schema.Struct({
	maxConcurrentDownloads: Num.u32,
	maxConcurrentWrites: Num.u32,
	theme: AppTheme,
	locale: Schema.String,
	defaultPage: DefaultPage,
	collapsedNavigation: Schema.Boolean,
	hideNametagSkinsPage: Schema.Boolean,
	advancedRendering: Schema.Boolean,
	nativeDecorations: Schema.Boolean,
	toggleSidebar: Schema.Boolean,
	syncThemeAcrossDevices: Schema.Boolean,
	syncBehaviorAcrossDevices: Schema.Boolean,
	syncFeaturesAcrossDevices: Schema.Boolean,
	showFilesTabInInstances: Schema.Boolean,
	showWorldsTabInInstances: Schema.Boolean,
	showScreenshotsTabInInstances: Schema.Boolean,
	showSkinSelectorInSidebar: Schema.Boolean,
	showJumpIn: Schema.Boolean,
	/** How many recent instances the nav rail shows, as many as fit at `QUICK_INSTANCES_MAX`. */
	quickInstanceCount: Num.u32.check(Schema.isLessThanOrEqualTo(QUICK_INSTANCES_MAX)),
	alwaysShowCopyDetails: Schema.Boolean,
	hideInstalledModpacks: Schema.Boolean,
	advancedFiltersCollapsed: Schema.Boolean,
	dismissedPhotosensitivityFilterWarning: Schema.Boolean,
	friendsActiveCollapsed: Schema.Boolean,
	friendsOnlineCollapsed: Schema.Boolean,
	friendsOfflineCollapsed: Schema.Boolean,
	friendsPendingCollapsed: Schema.Boolean,
	telemetry: Schema.Boolean,
	discordRpc: Schema.Boolean,
	personalizedAds: Schema.Boolean,
	forceFullscreen: Schema.Boolean,
	gameResolution: WindowSize,
	hideOnProcessStart: Schema.Boolean,
	refocusOnGameClose: Schema.Boolean,
	compactInstanceCards: Schema.Boolean,
	showPlayTime: Schema.Boolean,
	warnOnUnknownModpacks: Schema.Boolean,
	skipNonEssentialWarnings: Schema.Boolean,
	sandbox: SandboxSettings,
	/** Where instances and the engine's files go. A change moves them at the next start. */
	customDir: Schema.NullOr(hostPath()),
	developerMode: Schema.Boolean,
	featureFlags: Schema.Record(Schema.String, Schema.Boolean),
	skippedUpdate: Schema.NullOr(Schema.String),
	pendingUpdateToastForVersion: Schema.NullOr(Schema.String),
	autoDownloadUpdates: Schema.NullOr(Schema.Boolean),
})
export type ClientSettings = typeof ClientSettings.Type

export const UpdateChannel = Schema.Literals(['stable', 'beta', 'alpha'])
export type UpdateChannel = typeof UpdateChannel.Type

/** What only a Core has: its updates and the storage it lends the shared file pool. */
export const ServerSettings = Schema.Struct({
	updateChannel: UpdateChannel,
	/** Install updates as they come out. Off: only when the owner asks. */
	autoUpdate: Schema.Boolean,
	storageEnabled: Schema.Boolean,
	/** Bytes the store may hold. Null: a tenth of the disk's free space at start, 10 to 20 GiB. */
	storageCap: Schema.NullOr(Num.u64.check(Schema.isGreaterThan(0))),
	/** Bytes the store may serve a day. */
	storageEgressCap: Num.u64,
})
export type ServerSettings = typeof ServerSettings.Type

/**
 * Choosing what a Core installs next, by turning auto-update on or changing the channel, needs a
 * fresh ticket from another device. Get one, then set again.
 */
export class FreshTicketNeeded extends Schema.TaggedError<FreshTicketNeeded>()(
	'FreshTicketNeeded',
	{},
) {
	override get message(): string {
		return 'This change needs a fresh ticket.'
	}
}

/** The App's own settings. Its host answers them, so nothing fails but a defect. */
export const AppSettingsRpcs = RpcGroup.make(
	Rpc.make('GetSharedSettings', { success: SharedSettings }),
	Rpc.make('SetSharedSettings', { payload: { settings: SharedSettings } }),
	Rpc.make('WatchSharedSettings', { success: SharedSettings, stream: true }),
	Rpc.make('GetClientSettings', { success: ClientSettings }),
	Rpc.make('SetClientSettings', { payload: { settings: ClientSettings } }),
	Rpc.make('WatchClientSettings', { success: ClientSettings, stream: true }),
)

/** A Core's settings are its owner's. */
const access = [SessionEnded, Forbidden] as const

/** A Core's settings, over the connection. */
export const CoreSettingsRpcs = RpcGroup.make(
	Rpc.make('GetServerSettings', { success: ServerSettings, error: Schema.Union(access) }),
	Rpc.make('SetServerSettings', {
		payload: { settings: ServerSettings },
		error: Schema.Union([...access, FreshTicketNeeded]),
	}),
	Rpc.make('WatchServerSettings', {
		success: ServerSettings,
		error: Schema.Union(access),
		stream: true,
	}),
).annotateRpcs(Remote, true)
