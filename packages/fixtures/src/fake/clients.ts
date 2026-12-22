import { Backend, BackendRpcs } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import { AccountAuth, CurrentAccount } from '@amberite/contracts/backend'
import { PROTOCOL_VERSION } from '@amberite/contracts/core'
import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import { DesktopRpcs } from '@amberite/contracts/desktop'
import { NotJava } from '@amberite/contracts/host'
import { EngineRpcs, HostAccess } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'
import { RpcTest } from 'effect/rpc'

import type { FixtureState } from '../state.ts'
import { fakeGroup } from './rpcs.ts'
import { renderSkinPreview } from './skin-render.ts'
import { defaultSkins } from './skins.ts'

const GIB = 1024 ** 3

const java21 = {
	parsedVersion: 21,
	version: '21.0.8',
	architecture: 'x86_64',
	path: 'C:\\Users\\alice\\AppData\\Roaming\\Amberite\\meta\\java_versions\\zulu21\\bin\\javaw.exe',
}

// Whoever calls is the fixture's own account, or the engine's owner.
const auth = Layer.mergeAll(
	Layer.succeed(AccountAuth)((effect) => Effect.provideService(effect, CurrentAccount, {})),
	Layer.succeed(HostAccess)((effect) => effect),
)

/**
 * The clients the App shares, answered from `state` instead of a desktop host, a backend and
 * Cores. Modrinth stays real HTTP: the harness answers it from what it recorded. A call `state`
 * cannot answer waits forever and logs that it has no answer.
 */
export const fakeClients = (state: FixtureState) => {
	const signedIn = state.me && { userId: state.me.id, token: 'fixture' }
	const instance = (id: string) => state.instances.find((entry) => entry.instance.id === id)

	const desktop = Layer.effect(Desktop, RpcTest.makeClient(DesktopRpcs)).pipe(
		Layer.provide(
			fakeGroup('Desktop', DesktopRpcs, {
				WatchStartup: () => Stream.make({ _tag: 'Ready' } as const),
				// The installed Java is the only one on this machine.
				GetJavaAt: ({ path }) =>
					path === java21.path
						? Effect.succeed(java21)
						: Effect.fail(new NotJava({ path, detail: 'No Java here.' })),
				GetAppInfo: () =>
					Effect.succeed({
						version: '0.0.0',
						platform: 'windows' as const,
						osVersion: '',
						dev: true,
						updatesEnabled: false,
					}),
				WatchAppUpdate: () => Stream.make({ _tag: 'UpToDate' } as const),
				WatchAppDirectory: () => Stream.make({ current: 'C:/Amberite', movingTo: null }),
				WatchAccounts: () =>
					Stream.make({ signedIn, saved: state.me === null ? [] : [state.me.id] }),
				WatchMinecraftAccounts: () => Stream.make([]),
				WatchFriends: () =>
					Stream.make({
						userId: state.me?.id ?? null,
						friends: state.friends,
						blocked: [],
						connection: state.me === null ? ('offline' as const) : ('online' as const),
					}),
				WatchNotifications: () => Stream.make([]),
				WatchOnboarding: () => Stream.make(state.onboarding),
				WatchOpenRequests: () => Stream.make([]),
				GetClientSettings: () => Effect.succeed(state.settings),
				WatchClientSettings: () => Stream.make(state.settings),
				WatchSharedSettings: () =>
					Stream.make({
						memory: { maximum: 4096 },
						jvmArgs: [],
						envVars: [],
						hooks: { preLaunch: null, wrapper: null, postExit: null },
					}),
				WatchHiddenInstances: () => Stream.make([]),
				WatchInstanceGroups: () => Stream.make({ groups: [], memberships: {} }),
				WatchRecentWorlds: () => Stream.make([]),
				WatchScreenshots: () => Stream.make([]),
				WatchScreenshotGroups: () => Stream.make([]),
				// With no Minecraft account, the host lists only its default skins and no capes.
				WatchSkins: () => Stream.make(defaultSkins),
				WatchCapes: () => Stream.make([]),
				// The defaults are already 64 by 64 PNG data URLs.
				NormalizeSkinTexture: ({ url }) =>
					Effect.succeed(
						Uint8Array.from(atob(url?.split(',')[1] ?? ''), (char) => char.charCodeAt(0)),
					),
				RenderSkinPreview: ({ skin, capeTexture }) =>
					Effect.promise(() => renderSkinPreview(skin, capeTexture)),
			}),
		),
	)

	const engine = Layer.effect(Engine, RpcTest.makeClient(EngineRpcs)).pipe(
		Layer.provide([
			fakeGroup('Engine', EngineRpcs, {
				WatchInstances: () => Stream.make(state.instances.map((entry) => entry.instance)),
				WatchWarnings: () => Stream.never,
				WatchProcesses: () => Stream.make([]),
				WatchLaunching: () => Stream.make([]),
				WatchCrashes: () => Stream.make([]),
				WatchWorkflows: () => Stream.make([]),
				GetLoaderManifest: () => Effect.succeed({ gameVersions: [] }),
				// Every server answers; the harness reads a ping only by its form.
				GetServerStatus: () =>
					Effect.succeed({
						players: null,
						version: null,
						favicon: null,
						enforcesSecureChat: false,
						ping: 50,
					}),
				WatchContent: ({ instanceId }) => Stream.make(instance(instanceId)?.content ?? []),
				WatchInstanceWorlds: ({ instanceId }) => Stream.make(instance(instanceId)?.worlds ?? []),
				// Only the instance's own folder is listed.
				ListInstanceFiles: ({ instanceId, path }) =>
					Effect.succeed(path === '' ? (instance(instanceId)?.files ?? []) : []),
				WatchSharedInstanceUsers: ({ instanceId }) =>
					Stream.make(instance(instanceId)?.sharedWith ?? { user_ids: [], users: [], tokens: 0 }),
				WatchSharedInstanceInvites: ({ instanceId }) =>
					Stream.make(instance(instanceId)?.invites ?? []),
				WatchSharedInstanceHistory: ({ instanceId }) =>
					Stream.make(instance(instanceId)?.history ?? []),
				// Every instance can take the project; one matching a target is compatible.
				ListInstallCandidates: ({ targets }) =>
					Effect.succeed(
						state.instances.map(({ instance }) => ({
							id: instance.id,
							name: instance.name,
							icon_path: instance.iconPath,
							game_version: instance.gameVersion,
							loader: instance.loader,
							update_channel: instance.updateChannel,
							installed: false,
							compatible: targets.some(
								(target) =>
									target.game_version === instance.gameVersion && target.loader === instance.loader,
							),
						})),
					),
				// No fixture has launched the game, so there are no logs.
				ListInstanceLogs: () => Effect.succeed([]),
				WatchLiveLog: () => Stream.make({ _tag: 'Buffered' as const, output: '' }),
				// No fixture links a modpack yet.
				GetLinkedModpack: () => Effect.succeed(null),
				// In KiB: the 15.9 GiB the old App's stack reports on the machine it was recorded on.
				GetSystemMemory: () => Effect.succeed(Math.round(15.9 * 1024 * 1024)),
				// A store holding the fixture's game files, with the default 5 GiB kept for later.
				GetStoreUsage: () =>
					Effect.succeed({
						uniqueBytes: 1228 * 1024 ** 2,
						sharedBytes: 410 * 1024 ** 2,
						unusedCacheBytes: 0,
						estimatedSavedBytes: 410 * 1024 ** 2,
						privateCopyBytes: 0,
						objectCount: 1200,
						damagedObjects: 0,
						cacheLimitBytes: 5 * GIB,
					}),
				// Shares keep their last 10 versions.
				GetSharedHistorySettings: () => Effect.succeed({ kept: 10, entries: {} }),
				// The instance's game wants Java 21, and the App has already installed it.
				GetRecommendedJavaVersion: () => Effect.succeed(21),
				GetJavaVersions: () => Effect.succeed([java21]),
			}),
			auth,
		]),
	)

	const backend = Layer.effect(Backend, RpcTest.makeClient(BackendRpcs)).pipe(
		Layer.provide([
			fakeGroup('Backend', BackendRpcs, {
				GetUsers: ({ ids }) =>
					Effect.succeed(
						[...(state.me === null ? [] : [state.me]), ...state.users].filter((user) =>
							ids.includes(user.id),
						),
					),
				ListCores: () => Effect.succeed(state.cores),
				// Nothing stored on anyone's Core yet, out of the free allowance.
				GetShareStorage: () => Effect.succeed({ used: 0, allowance: 3 * GIB, shares: [] }),
				// The backend finds accounts by the start of their name.
				SearchUsers: ({ query }) =>
					Effect.succeed(
						state.users
							.filter((user) => user.username.toLowerCase().startsWith(query.toLowerCase()))
							.map(({ id, username, avatarUrl }) => ({ id, username, avatarUrl })),
					),
				// Nothing synced from another device, and nothing reads a save back.
				GetChosenPreferences: () => Effect.succeed({}),
				EditPreferences: () => Effect.never,
			}),
			auth,
		]),
	)

	const cores = Layer.effect(
		Cores,
		Effect.map(
			Layer.build(
				fakeGroup('Core', CoreRpcs, {
					WatchWorkflows: () => Stream.make([]),
					// No fixture makes a server yet.
					WatchServers: () => Stream.make([]),
					CheckHealth: () =>
						Effect.succeed({
							protocol: PROTOCOL_VERSION,
							version: '0.0.0',
							coreId: state.cores[0]?.id ?? '',
						}),
					// A fresh Core: pooling on, nothing stored, not yet a service.
					GetStorage: () =>
						Effect.succeed({
							enabled: true,
							cap: 20 * GIB,
							egressCap: 50 * GIB,
							used: 0,
							free: 624 * GIB,
							egressToday: 0,
							service: false,
							versions: 0,
						}),
				}).pipe(Layer.merge(auth)),
			),
			(handlers) =>
				Cores.of({
					client: () => Effect.provide(RpcTest.makeClient(CoreRpcs), handlers),
					reachable: () => Stream.make('online' as const),
				}),
		),
	)

	return Layer.mergeAll(
		desktop,
		engine,
		backend,
		cores,
		Modrinth.layer({ userAgent: 'amberite/app' }),
	).pipe(
		Layer.provideMerge(Session.follow(Stream.make(signedIn))),
		Layer.provideMerge(Reactivity.layer),
	)
}
