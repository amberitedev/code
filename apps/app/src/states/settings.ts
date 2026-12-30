import { Forbidden as BackendForbidden, type UserPreferences } from '@amberite/contracts/backend'
import { Forbidden } from '@amberite/contracts/engine'
import { ThisComputerNotAllowed } from '@amberite/contracts/host'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import { clientSettings } from '../settings/fixtures.ts'
import { type Fields, world } from './instances.ts'
import { friend, known, type State } from './servers.ts'
import { still, type World } from './world.ts'

const GIB = 1024 ** 3

const preferences: UserPreferences = {
	appearance: { auto: false, theme: 'cocoa' },
	behavior: {
		minimizeApp: false,
		refocusOnGameClose: false,
		hideRightSidebar: false,
		showJumpIn: true,
		compactInstanceCards: false,
		showPlayTime: true,
		hideNametag: false,
		showAllScreenshots: false,
		showFilesTabInInstances: true,
		showWorldsTabInInstances: true,
		showScreenshotsTabInInstances: true,
		showSkinSelectorInSidebar: true,
		quickInstanceCount: 3,
		warnOnUnknownModpacks: true,
		skipNonEssentialWarnings: false,
	},
	localization: { locale: 'en-US' },
	layouts: {
		mods: 'rows',
		plugins: 'rows',
		datapacks: 'rows',
		shaders: 'rows',
		resourcepacks: 'rows',
		modpacks: 'rows',
		servers: 'rows',
		users: 'rows',
	},
	sidebars: { rightAlignedSearch: false, leftAlignedContent: false },
	social: {
		friendPrivacy: 'everyone',
		sharedInstancesPrivacy: 'friends',
		activityPrivacy: 'friends',
	},
}

const person = (username: string, displayName: string | null) => ({
	userId: username,
	username,
	displayName,
	avatarUrl: null,
})
const people = (blocked: ReadonlyArray<ReturnType<typeof person>>) => ({
	userId: 'me',
	friends: [friend('Ada', true)],
	blocked,
	connection: 'online' as const,
})

const accountOf = (names: ReadonlyArray<string>): World['account'] => {
	const account = known([])
	return account._tag === 'Known'
		? {
				...account,
				minecraftAccounts: names.map((name, index) => ({ id: name, name, main: index === 0 })),
			}
		: account
}

const kept = (version: number, current: boolean) => ({
	version,
	created: '2026-12-20T12:00:00Z',
	bytes: 40 * 1024 ** 2,
	ready: true,
	current,
})

/** The App with every settings page answered. Each opens at Home, where the rail has Settings. */
const page = (
	over: Fields & {
		readonly backend?: World['backend']
		readonly settings?: Partial<typeof clientSettings>
	} = {},
): State => {
	const settings = {
		...clientSettings,
		theme: 'cocoa' as const,
		quickInstanceCount: 3,
		...over.settings,
	}
	return {
		at: '/',
		world: {
			...world({
				account: over.account ?? accountOf(['ui-dev', 'SecondName']),
				desktop: {
					WatchClientSettings: () => still(settings),
					GetClientSettings: () => Effect.succeed(settings),
					WatchSharedSettings: () =>
						still({
							memory: { maximum: 2048 },
							jvmArgs: [],
							envVars: [],
							hooks: { preLaunch: null, wrapper: null, postExit: null },
						}),
					WatchAppDirectory: () =>
						still({ current: 'C:\\Users\\ui-dev\\AppData\\Roaming\\Amberite', movingTo: null }),
					WatchFriends: () =>
						still(people([person('griefer', 'The Griefer'), person('spammer', null)])),
					...over.desktop,
				},
				engine: {
					GetStoreUsage: () =>
						Effect.succeed({
							uniqueBytes: 6 * GIB,
							sharedBytes: 3 * GIB,
							unusedCacheBytes: 1 * GIB,
							estimatedSavedBytes: 4 * GIB,
							privateCopyBytes: 0,
							objectCount: 1200,
							damagedObjects: 0,
							cacheLimitBytes: 5 * GIB,
						}),
					...over.engine,
				},
			}),
			backend: {
				GetPreferences: () => Effect.succeed(preferences),
				GetShareStorage: () =>
					Effect.succeed({
						used: 120 * 1024 ** 2,
						allowance: 500 * 1024 ** 2,
						shares: [
							{
								id: 'share',
								name: 'Cozy survival',
								counted: true,
								used: 120 * 1024 ** 2,
								size: 120 * 1024 ** 2,
								cores: [],
								versions: [kept(3, true), kept(2, false), kept(1, false)],
							},
						],
					}),
				...over.backend,
			},
		},
	}
}

const refused = 'The App could not read its settings.'

/** The App's settings popup, by the name `states.html` opens it with. */
export const SETTINGS_STATES: Readonly<Record<string, State>> = {
	settings: page(),
	'settings-developer': page({ settings: { developerMode: true } }),
	'settings-signed-out': page({ account: { _tag: 'SignedOut' } }),
	'settings-unreachable': page({ account: { _tag: 'Unreachable', userId: 'me' } }),
	'settings-one-account': page({
		account: accountOf(['ui-dev']),
		desktop: { WatchFriends: () => still(people([])) },
	}),
	'settings-sandbox-refused': page({
		settings: { sandbox: { ...clientSettings.sandbox, mode: 'always' } },
		desktop: {
			GetSandboxUnavailableReason: () => Effect.succeed(null),
			GetThisComputerNeedsAllowing: () => Effect.succeed(true),
			AllowThisComputer: () =>
				Effect.fail(new ThisComputerNotAllowed({ detail: 'The prompt was closed.' })),
		},
	}),
	'settings-moving': page({
		settings: { customDir: 'D:\\Games\\Amberite' },
		desktop: {
			WatchAppDirectory: () =>
				still({
					current: 'C:\\Users\\ui-dev\\AppData\\Roaming\\Amberite',
					movingTo: 'D:\\Games\\Amberite',
				}),
		},
	}),
	'settings-updating': page({
		desktop: {
			WatchAppUpdate: () => still({ _tag: 'Downloading', version: '1.2.0', progress: 0.4 }),
		},
	}),
	'settings-loading': page({
		desktop: {
			WatchClientSettings: () => Stream.never,
			WatchSharedSettings: () => Stream.never,
			WatchAppDirectory: () => Stream.never,
			WatchFriends: () => Stream.never,
		},
		engine: { GetStoreUsage: () => Effect.never, GetSystemMemory: () => Effect.never },
		backend: { GetPreferences: () => Effect.never, GetShareStorage: () => Effect.never },
	}),
	'settings-failed': page({
		desktop: {
			WatchSharedSettings: () => Stream.die(refused),
			WatchFriends: () =>
				still({ userId: 'me', friends: [], blocked: [], connection: 'offline' as const }),
		},
		engine: {
			GetStoreUsage: () => Effect.fail(new Forbidden({ message: refused })),
			GetSystemMemory: () => Effect.fail(new Forbidden({ message: refused })),
		},
		backend: { GetPreferences: () => Effect.fail(BackendForbidden.of('notAdmin')) },
	}),
}
