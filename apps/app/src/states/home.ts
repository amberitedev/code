import type { Instance } from '@amberite/contracts/engine'
import { FAVORITES_GROUP_ID } from '@amberite/contracts/playing'
import * as Effect from 'effect/Effect'

import { instance, onCore, share } from '../playing/testInstance.ts'
import { at, install, modpack, shared, survival } from './instances.ts'
import { friend, known, type State } from './servers.ts'
import { still, type World } from './world.ts'

const fields = { created: at('2026-01-01T12:00:00Z'), modified: at('2026-01-01T12:00:00Z') }
const vanilla = instance('vanilla', { ...fields, name: 'Plain vanilla', loader: 'vanilla' })
const three = [vanilla, survival(), modpack]

const more = (
	[
		['skyblock', 'Skyblock with friends', 'forge', '1.20.1'],
		['creative', 'Creative builds', 'fabric', '1.21.1'],
		['testing', 'Mod testing', 'neoforge', '1.21.1'],
		['old', 'The very long name of an instance that nobody wanted to shorten', 'quilt', '1.19.2'],
		['snapshot', 'Snapshot', 'vanilla', '1.21.4'],
	] as const
).map(([id, name, loader, gameVersion], index) =>
	instance(id, {
		...fields,
		name,
		loader,
		gameVersion,
		lastPlayed: at(`2026-12-2${index}T12:00:00Z`),
		submittedTimePlayed: 3600 * (index + 1),
	}),
)
const many = [...three, ...more]

/** The two shares `modrinth-ui-dev` has: one of a friend, one of the user's own. */
const weekend = share('weekend', { name: 'Weekend adventure', ownerId: 'steve' })
const oldLaptop = share('old-laptop', { name: 'Old laptop', ownerId: 'me', owned: true })

const groups = {
	groups: [
		{ id: FAVORITES_GROUP_ID, name: 'Favorites' },
		{ id: 'smp', name: 'SMP' },
		{ id: 'builds', name: 'Builds' },
		{ id: 'nothing', name: 'Empty group' },
	],
	memberships: {
		survival: ['smp', FAVORITES_GROUP_ID],
		skyblock: ['smp'],
		creative: ['builds'],
	},
}

type Home = {
	readonly instances?: ReadonlyArray<Instance>
	readonly shares?: ReadonlyArray<typeof weekend>
	readonly cores?: Parameters<typeof known>[0]
	readonly created?: boolean
	readonly engine?: World['engine']
	readonly desktop?: World['desktop']
	readonly core?: World['core']
	readonly account?: World['account']
}

const home = (over: Home = {}): State => {
	const account = known(over.cores ?? [])
	return {
		at: '/',
		world: {
			account:
				over.account ??
				(account._tag === 'Known' ? { ...account, shares: over.shares ?? [] } : account),
			engine: {
				WatchInstances: () => still(over.instances ?? three),
				GetRecommendedJavaVersion: () => Effect.succeed(21),
				GetSystemMemory: () => Effect.succeed(16 * 1024 * 1024),
				...over.engine,
			},
			desktop: {
				WatchFriends: () =>
					still({
						userId: 'me',
						friends: [friend('jellysquid3', true)],
						blocked: [],
						connection: 'online' as const,
					}),
				WatchOnboarding: () =>
					still({
						createdInstance: over.created ?? true,
						signedIntoMinecraft: true,
						showChecklist: false,
					}),
				GetDefaultLauncherPath: ({ launcherType }) =>
					Effect.succeed(
						launcherType === 'PrismLauncher' || launcherType === 'MultiMC'
							? `C:/Launchers/${launcherType}`
							: null,
					),
				ListImportableInstances: ({ launcherType }) =>
					Effect.succeed(
						launcherType === 'PrismLauncher'
							? ['All the Mods 10', 'Better MC', 'Vanilla plus']
							: launcherType === 'MultiMC'
								? ['Old world', 'Speedrun']
								: [],
					),
				...over.desktop,
			},
			backend: {
				GetUsers: ({ ids }) =>
					Effect.succeed(
						ids.map((id) => ({
							id,
							username: id,
							displayName: null,
							avatarUrl: null,
							bio: null,
							created: '2026-01-01T12:00:00Z',
							role: 'developer' as const,
							allowFriendRequests: true,
						})),
					),
			},
			...(over.core && { core: over.core }),
		},
	}
}

const cores = [
	{
		id: 'home',
		name: 'Home',
		version: '0.1.0',
		address: '192.168.1.5:8443',
		publicAddress: null,
		certFingerprint: null,
		created: '2026-01-01T12:00:00Z',
		lastSeen: '2026-12-24T12:00:00Z',
	},
]

export const HOME_STATES: Readonly<Record<string, State>> = {
	home: home(),
	'home-welcome': home({ instances: [], created: false }),
	'home-empty': home({ instances: [] }),
	'home-one': home({ instances: [survival()] }),
	'home-many': home({ instances: many }),
	'home-grouped': home({
		instances: many,
		desktop: { WatchInstanceGroups: () => still(groups) },
	}),
	'home-shares': home({
		instances: [vanilla, survival({ sharedInstance: shared() }), modpack],
		shares: [weekend, oldLaptop],
	}),
	'home-cores': home({
		cores,
		core: {
			WatchServers: () =>
				still([onCore('Running server', { power: 'running' }).server, onCore('SMP server').server]),
		},
	}),
	'home-running': home({
		engine: {
			WatchProcesses: () =>
				still([
					{
						processId: 'game',
						instanceId: 'survival',
						instancePath: 'survival',
						instanceName: 'Cozy survival',
						startTime: at('2026-12-24T12:00:00Z'),
						stop: 'ask' as const,
					},
				]),
		},
	}),
	'home-starting': home({ engine: { WatchLaunching: () => still(['survival']) } }),
	'home-installing': home({
		instances: [vanilla, survival({ installStage: 'minecraftInstalling' }), modpack],
		engine: { WatchWorkflows: () => still([install({ _tag: 'Running' })]) },
	}),
	'home-not-installed': home({
		instances: [vanilla, survival({ installStage: 'notInstalled' }), modpack],
	}),
	'home-hidden': home({
		instances: many,
		shares: [weekend],
		desktop: {
			WatchHiddenInstances: () => still(['survival', 'skyblock', 'weekend']),
		},
	}),
	'home-signed-out': home({ account: { _tag: 'SignedOut' } }),
}
