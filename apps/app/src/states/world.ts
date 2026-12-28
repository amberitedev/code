import { Backend, BackendRpcs } from '@amberite/client-runtime/backend'
import { type CoreClient, Cores, type Reach } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session, type SignedIn } from '@amberite/client-runtime/session'
import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import { type AccountState, DesktopRpcs } from '@amberite/contracts/desktop'
import { EngineRpcs } from '@amberite/contracts/engine'
import type { ClientSettings } from '@amberite/contracts/settings'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Reactivity from 'effect/reactivity/Reactivity'
import { type Rpc, type RpcGroup, RpcSchema } from 'effect/rpc'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

/** `now`, and nothing after it. */
export const still = <A>(now: A): Stream.Stream<A> => Stream.concat(Stream.make(now), Stream.never)

type Answers<Group> = {
	readonly [Current in RpcGroup.Rpcs<Group> as Current['_tag']]?: Rpc.ToHandlerFn<Current, never>
}

/** A client that gives `answers`, and never answers any other call. */
const client = <C>(
	group: { readonly requests: ReadonlyMap<string, unknown> },
	answers: object,
): C => {
	const pending = Object.fromEntries(
		Array.from(group.requests as ReadonlyMap<string, Rpc.AnyWithProps>, ([tag, rpc]) => [
			tag,
			() =>
				RpcSchema.isStreamSchema(rpc.successSchema)
					? Stream.fromEffectDrain(noAnswer(tag))
					: noAnswer(tag),
		]),
	)
	// `pending` has every tag of the group, which TypeScript cannot follow.
	return { ...pending, ...answers } as C
}

const noAnswer = (tag: string) =>
	Effect.andThen(Effect.logWarning(`No answer for ${tag}`), Effect.never)

/** Everything outside the page: who is signed in, their Cores, and what each program answers. */
export type World = {
	readonly account: AccountState
	readonly reach?: Reach
	readonly desktop?: Answers<typeof DesktopRpcs>
	readonly engine?: Answers<typeof EngineRpcs>
	readonly core?: Answers<typeof CoreRpcs>
	readonly backend?: Answers<typeof BackendRpcs>
}

const settings: ClientSettings = {
	maxConcurrentDownloads: 10,
	maxConcurrentWrites: 10,
	theme: 'cocoa',
	locale: 'en-US',
	defaultPage: 'home',
	collapsedNavigation: true,
	hideNametagSkinsPage: false,
	advancedRendering: true,
	nativeDecorations: false,
	toggleSidebar: false,
	syncThemeAcrossDevices: false,
	syncBehaviorAcrossDevices: false,
	syncFeaturesAcrossDevices: false,
	showFilesTabInInstances: true,
	showWorldsTabInInstances: true,
	showScreenshotsTabInInstances: true,
	showSkinSelectorInSidebar: true,
	showJumpIn: true,
	quickInstanceCount: 3,
	alwaysShowCopyDetails: false,
	hideInstalledModpacks: false,
	advancedFiltersCollapsed: true,
	dismissedPhotosensitivityFilterWarning: false,
	friendsActiveCollapsed: false,
	friendsOnlineCollapsed: false,
	friendsOfflineCollapsed: false,
	friendsPendingCollapsed: false,
	telemetry: false,
	discordRpc: false,
	personalizedAds: false,
	forceFullscreen: false,
	gameResolution: { width: 854, height: 480 },
	hideOnProcessStart: false,
	refocusOnGameClose: false,
	compactInstanceCards: false,
	showPlayTime: true,
	warnOnUnknownModpacks: true,
	skipNonEssentialWarnings: false,
	sandbox: {
		mode: 'never',
		allowNetwork: true,
		allowDownloads: false,
		allowDocuments: false,
		extraPaths: [],
	},
	customDir: null,
	developerMode: false,
	featureFlags: {},
	skippedUpdate: null,
	pendingUpdateToastForVersion: null,
	autoDownloadUpdates: null,
}

/** The App's clients in `world`, in place of `clients.ts` and the desktop host's. */
export const pretend = (world: World) => {
	const userId =
		world.account._tag === 'Known'
			? world.account.user.id
			: world.account._tag === 'Unreachable'
				? world.account.userId
				: null
	const signedIn = userId === null ? null : { userId, token: 'made-up' }
	const desktop = client<Desktop['Service']>(DesktopRpcs, {
		WatchStartup: () => still({ _tag: 'Ready' } as const),
		GetAppInfo: () =>
			Effect.succeed({
				version: '1.0.0-local',
				platform: 'windows' as const,
				osVersion: '10.0.26300',
				dev: true,
				updatesEnabled: false,
			}),
		WatchAccounts: () => still({ signedIn, saved: userId === null ? [] : [userId] }),
		WatchAccount: () => still(world.account),
		RefreshAccount: () => Effect.void,
		WatchClientSettings: () => still(settings),
		GetClientSettings: () => Effect.succeed(settings),
		WatchSharedSettings: () =>
			still({
				memory: { maximum: 2048 },
				jvmArgs: [],
				envVars: [],
				hooks: { preLaunch: null, wrapper: null, postExit: null },
			}),
		WatchFriends: () => still({ userId, friends: [], blocked: [], connection: 'online' as const }),
		WatchNotifications: () => still([]),
		WatchMinecraftAccounts: () =>
			still([{ id: '00000000-0000-4000-8000-000000000001', name: 'UiDev', active: true }]),
		WatchOnboarding: () =>
			still({ createdInstance: true, signedIntoMinecraft: true, showChecklist: false }),
		WatchAppUpdate: () => still({ _tag: 'UpToDate' } as const),
		WatchOpenRequests: () => still([]),
		WatchScreenshots: () => still([]),
		WatchScreenshotGroups: () => still([]),
		WatchHiddenInstances: () => still([]),
		WatchInstanceGroups: () => still({ groups: [], memberships: {} }),
		WatchRecentWorlds: () => still([]),
		...world.desktop,
	} satisfies Answers<typeof DesktopRpcs>)
	const core = client<CoreClient>(CoreRpcs, world.core ?? {})
	const written = new Map<string, string>()
	return Layer.mergeAll(
		// Made-up files are on the web, so a path is its own address. Only drawn icons are written.
		Layer.succeed(FileUrls.FileUrls)({ url: (path) => written.get(path) ?? path }),
		FileSystem.layerNoop({
			makeTempFile: () => Effect.sync(() => `icon-${written.size}.png`),
			readFile: (path) =>
				Effect.promise(() =>
					// Reads a made-up file of the states page, with no client to stand in for.
					// @effect-diagnostics-next-line globalFetchInEffect:off
					fetch(path).then(async (answer) => new Uint8Array(await answer.arrayBuffer())),
				),
			writeFile: (path, image) =>
				Effect.sync(() => {
					written.set(path, URL.createObjectURL(new Blob([new Uint8Array(image)])))
				}),
		}),
		Layer.succeed(Engine)(
			client<Engine['Service']>(EngineRpcs, {
				WatchInstances: () => still([]),
				WatchWorkflows: () => still([]),
				WatchProcesses: () => still([]),
				WatchLaunching: () => still([]),
				WatchCrashes: () => still([]),
				WatchWarnings: () => Stream.never,
				WatchLoadingBars: () => still([]),
				GetLoaderManifest: () =>
					Effect.succeed({
						gameVersions: ['26.4.1', '26.4', '1.21.1'].map((id) => ({
							id,
							stable: true,
							loaders: [
								{ id: '0.20.1', url: '', stable: true },
								{ id: '0.16.9', url: '', stable: false },
							],
						})),
					}),
				...world.engine,
			}),
		),
		Layer.succeed(Cores)({
			client: Effect.fn('Cores.client')(() => Effect.succeed(core)),
			reachable: () => still(world.reach ?? ('online' as const)),
		}),
		Layer.succeed(Backend)(client<Backend['Service']>(BackendRpcs, world.backend ?? {})),
		Modrinth.layer({ userAgent: 'amberite/app/states' }),
		Layer.effect(
			Session,
			Effect.map(SubscriptionRef.make<SignedIn | null>(signedIn), (signedIn) =>
				Session.of({ signedIn }),
			),
		),
	).pipe(Layer.provideMerge(Layer.mergeAll(Reactivity.layer, Layer.succeed(Desktop)(desktop))))
}
