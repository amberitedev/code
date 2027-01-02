import { MinecraftUnreachable } from '@amberite/contracts/accounts'
import type { AppUpdate, OpenRequest } from '@amberite/contracts/host'
import type { Friend, Friends, StartupFailure } from '@amberite/contracts/desktop'
import { InstallFailed, type LoadingBar, type WorkflowRun } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'

import { takesProjects } from './browse.ts'
import { at, type Fields, install, survival, world } from './instances.ts'
import { friend, type State } from './servers.ts'
import { still, type World } from './world.ts'

const home = (over: Fields = {}, page = '/'): State => ({
	at: page,
	world: { ...world(over), backend: people },
})

const game = (instanceId: string, instanceName: string, seconds: number) => ({
	processId: instanceId,
	instanceId,
	instancePath: instanceId,
	instanceName,
	startTime: DateTime.subtract(DateTime.nowUnsafe(), { seconds }),
	stop: 'ask' as const,
})
const running = (...games: ReadonlyArray<ReturnType<typeof game>>): Fields => ({
	engine: { WatchProcesses: () => still(games) },
})

const request = (username: string, incoming: boolean): Friend => ({
	...friend(username, false),
	accepted: false,
	incoming,
})
const everyone: ReadonlyArray<Friend> = [
	{ ...friend('steve', true), presence: { playing: 'Cozy survival' } },
	friend('jellysquid3', true),
	friend('notch', false),
	request('alex', true),
	request('herobrine', false),
]
const friends = (over: Partial<Friends>): Fields => ({
	desktop: {
		WatchFriends: () =>
			still({
				userId: 'me',
				friends: everyone,
				blocked: [],
				connection: 'online' as const,
				...over,
			}),
	},
})
const people: NonNullable<World['backend']> = {
	SearchUsers: ({ query }) =>
		Effect.succeed(
			['alexandra', 'notchling', 'stella', 'steve', 'stevo']
				.filter((name) => name.startsWith(query.toLowerCase()))
				.map((name) => ({ id: name, username: name, displayName: null, avatarUrl: null })),
		),
	GetUsers: ({ ids }) =>
		Effect.succeed(
			ids.map((id) => ({
				id,
				username: id,
				displayName: null,
				avatarUrl: null,
				bio: 'A made-up account',
				created: '2026-01-01T12:00:00Z',
				role: 'developer' as const,
				allowFriendRequests: null,
			})),
		),
}

const failed: WorkflowRun['status'] = {
	_tag: 'Failed',
	error: new InstallFailed({
		phase: 'downloading_minecraft',
		kind: 'network',
		cause: 'The download stopped halfway.',
	}),
}
const installs = (...runs: ReadonlyArray<WorkflowRun>): Fields => ({
	survival: survival({ installStage: 'minecraftInstalling' }),
	engine: { WatchWorkflows: () => still(runs) },
})
const download = (over: Partial<WorkflowRun>, seconds: number): WorkflowRun => ({
	...install({ _tag: 'Running' }),
	progress: { current: 90_000_000 + seconds * 4_200_000, total: 420_000_000 },
	...over,
})
/** The engine's list a second apart, so downloads move and one can leave it. */
const everySecond = (runs: (second: number) => ReadonlyArray<WorkflowRun>): Fields => ({
	engine: {
		WatchWorkflows: () =>
			Stream.concat(
				Stream.make(0),
				Stream.fromSchedule(Schedule.spaced('1 second')).pipe(Stream.map((n) => n + 1)),
			).pipe(Stream.take(40), Stream.map(runs), Stream.concat(Stream.never)),
	},
})
const failedInstall: WorkflowRun = {
	...install(failed),
	executionId: 'failed',
	instanceId: 'vanilla',
	title: 'Plain vanilla',
}
const exporting: LoadingBar = {
	id: 'export',
	message: 'Exporting',
	total: 100,
	current: 40,
	kind: { _tag: 'PackExport', instanceId: 'survival', instanceName: 'Cozy survival' },
}

const update = (state: AppUpdate): Fields => ({
	desktop: {
		GetAppInfo: () =>
			Effect.succeed({
				version: '1.1.0',
				platform: 'windows' as const,
				osVersion: '10.0.26300',
				dev: true,
				updatesEnabled: true,
			}),
		// A download shows once the App found the update on a metered network.
		WatchAppUpdate: () =>
			state._tag === 'Downloading'
				? Stream.concat(
						Stream.succeed<AppUpdate>({ _tag: 'Available', version: '1.2.0', size: 52_000_000 }),
						still<AppUpdate>(state).pipe(Stream.schedule(Schedule.spaced('1 second'))),
					)
				: still(state),
		CheckForUpdate: () => Effect.void,
		CheckNetworkMetered: () => Effect.succeed(true),
		RestartApp: () => Effect.never,
	},
})
const opened = (request: OpenRequest): Fields => ({
	desktop: {
		WatchOpenRequests: () => still([{ id: 1, request }]),
		TakeOpenRequest: () => Effect.succeed(true),
	},
})

const openedFile = (externalFiles: ReadonlyArray<string>): Fields => ({
	...opened({ _tag: 'InstallModpackFile', path: 'C:/Downloads/Skyblock.mrpack' }),
	engine: {
		PreviewModpackFile: () =>
			Effect.succeed({ name: 'Skyblock', unknownFile: true, externalFiles }),
	},
})
const startFailed = (reason: StartupFailure): State => ({
	at: '/',
	world: {
		...world(),
		desktop: {
			...world().desktop,
			WatchStartup: () => still({ _tag: 'Failed', reason } as const),
		},
	},
})

/** The App around the pages. */
export const SHELL_STATES: Readonly<Record<string, State>> = {
	shell: home(),
	'shell-running': home(running(game('survival', 'Cozy survival', 65))),
	'shell-running-several': home(
		running(
			game('survival', 'Cozy survival', 65),
			game('vanilla', 'Plain vanilla', 4000),
			game('modpack', 'Fabulously Optimized', 400),
		),
	),
	'shell-crashed': home({
		engine: {
			WatchCrashes: () =>
				still([
					{
						instanceId: 'survival',
						instanceName: 'Cozy survival',
						at: at('2026-12-24T12:00:00Z'),
					},
				]),
		},
	}),
	'shell-installing': home(installs(install({ _tag: 'Running' }))),
	'shell-install-failed': home(installs(install(failed))),
	'shell-downloads': home({
		...installs(install({ _tag: 'Running' }), failedInstall),
		engine: {
			...installs(install({ _tag: 'Running' }), failedInstall).engine,
			WatchLoadingBars: () => still([exporting]),
		},
	}),
	/** One install, done after four seconds. */
	'shell-task-finishes': home(everySecond((second) => (second < 4 ? [download({}, second)] : []))),
	/** One failed, two downloading, and one that finished. */
	'shell-tasks': home(
		everySecond((second) => [
			download({}, second),
			{
				...download({}, second),
				executionId: 'content',
				workflow: 'InstallPackToExistingInstance',
				instanceId: 'modpack',
				title: 'Fabulously Optimized',
				phase: 'downloading_content',
				details: { type: 'empty' },
				progress: { current: 12 + second, total: 48 },
			},
			failedInstall,
			...(second < 1
				? [{ ...download({}, second), executionId: 'done', title: 'Weekend adventure' }]
				: []),
		]),
	),
	'shell-friends': home(friends({})),
	'shell-friends-empty': home(friends({ friends: [] })),
	'shell-friends-offline': home(friends({ connection: 'offline' })),
	'shell-signed-out': home({
		account: { _tag: 'SignedOut' },
		...friends({ userId: null, friends: [], connection: 'offline' }),
	}),
	'shell-update': home(update({ _tag: 'Available', version: '1.2.0', size: 52_000_000 })),
	'shell-update-downloading': home(
		update({ _tag: 'Downloading', version: '1.2.0', progress: 0.4 }),
	),
	'shell-update-ready': home(update({ _tag: 'Downloaded', version: '1.2.0' })),
	'shell-auth-down': home({
		desktop: {
			CheckMinecraftReachable: () => Effect.fail(new MinecraftUnreachable({ detail: 'timed out' })),
		},
	}),
	'shell-not-found': home({}, '/nowhere'),
	'shell-open-mod': home({
		...opened({ _tag: 'InstallProject', projectId: 'AANobbMI' }),
		...takesProjects,
	}),
	'shell-open-pack': home(opened({ _tag: 'InstallProject', projectId: '1KVo5zza' })),
	'shell-starting': {
		at: '/',
		world: {
			...world(),
			desktop: { ...world().desktop, WatchStartup: () => still({ _tag: 'Starting' } as const) },
		},
	},
	'shell-start-failed': startFailed({ _tag: 'Unknown', detail: 'The database is locked.' }),
	'shell-move-failed': startFailed({ _tag: 'DirectoryMoveFailed' }),
	'shell-move-no-space': startFailed({ _tag: 'DirectoryMoveNoSpace' }),
	'shell-open-unknown-pack': home(openedFile(['mods/secret-mod.jar', 'mods/other-mod.jar'])),
	'shell-open-unknown-file': home(openedFile([])),
}
