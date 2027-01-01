import type { Friend, Screenshot } from '@amberite/contracts/desktop'
import type {
	ContentRow,
	Instance,
	InstanceWorld,
	Log,
	ServerStatus,
	SharedInstanceAttachment,
	SharedInstanceHistoryEntry,
	WorkflowRun,
} from '@amberite/contracts/engine'
import { type ProjectType, ServerUnreachable } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import { instance } from '../playing/testInstance.ts'
import { diff, file, friend, home, invited, known, pack, packFile, type State } from './servers.ts'
import { withNames } from './names.ts'
import { still, type World } from './world.ts'

export const at = (iso: string) => DateTime.makeUnsafe(iso)

// The same three instances `modrinth-ui-dev` starts with, so both sides show the same.
const fields = { created: at('2026-01-01T12:00:00Z'), modified: at('2026-01-01T12:00:00Z') }
export const vanilla = instance('vanilla', { ...fields, name: 'Plain vanilla', loader: 'vanilla' })
export const survival = (over: Partial<Instance> = {}) =>
	instance('survival', { ...fields, name: 'Cozy survival', ...over })
export const modpack = instance('modpack', {
	...fields,
	name: 'Fabulously Optimized',
	iconPath: pack.project.iconUrl ?? null,
	link: { _tag: 'ModrinthModpack', projectId: pack.project.id, versionId: 'N276l2ON' },
})

const FOLDERS = { mod: 'mods', resourcepack: 'resourcepacks', shaderpack: 'shaderpacks' } as const

const row = (
	type: ProjectType & keyof typeof FOLDERS,
	name: string,
	projectId: string,
	versionId: string,
	modified: string,
	newer: string | null = null,
): ContentRow => ({
	path: `${FOLDERS[type]}/${name}`,
	file_name: name,
	hash: versionId,
	size: 1_578_357,
	enabled: true,
	locked: false,
	project_type: type,
	project_id: projectId,
	version_id: versionId,
	update_version_id: newer,
	modified,
	source_kind: 'local',
	embedded_metadata: null,
})
export const content = [
	row(
		'mod',
		'sodium-fabric-0.8.14+mc1.21.1.jar',
		'AANobbMI',
		'89KWO2YP',
		'2026-12-08T00:27:04Z',
		'P6SEPTir',
	),
	row('mod', 'lithium-fabric-0.15.4+mc1.21.1.jar', 'gvQqBUqZ', 'N08Z8wog', '2026-06-27T17:11:51Z'),
	row(
		'mod',
		'iris-fabric-1.8.14-beta.1+mc1.21.1.jar',
		'YL57xq9U',
		'bAo1Qhte',
		'2026-06-13T15:56:42Z',
	),
	row('mod', 'modmenu-11.0.5.jar', 'mOgUt4GM', '6lgOkclV', '2026-09-24T19:00:03Z'),
	row('resourcepack', 'Faithful 32x - 1.21.1.zip', 'w0TnApzs', 'ruZOIEZE', '2026-06-19T17:18:46Z'),
	row(
		'shaderpack',
		'ComplementaryReimagined_r5.10.1.zip',
		'HVnmMxH1',
		'fokAwHpM',
		'2026-12-03T19:11:47Z',
	),
].map(withNames)

const newWorld: InstanceWorld = {
	key: 'singleplayer:New World',
	name: 'New World',
	lastPlayed: at('2026-01-02T12:00:00Z'),
	icon: null,
	displayStatus: 'normal',
	kind: {
		_tag: 'Singleplayer',
		path: 'New World',
		gameMode: 'survival',
		hardcore: false,
		locked: false,
	},
}
export const server = (
	index: number,
	name: string,
	address: string,
	over: Partial<Extract<InstanceWorld['kind'], { readonly _tag: 'Server' }>> = {},
): InstanceWorld => ({
	key: `server:${index}`,
	name,
	lastPlayed: null,
	icon: null,
	displayStatus: 'normal',
	kind: {
		_tag: 'Server',
		index,
		serverId: null,
		source: 'localDesynced',
		address,
		packStatus: 'prompt',
		projectId: null,
		contentKind: null,
		...over,
	},
})
const publicServer = server(0, 'A public server', 'mc.example.com')
const answer: ServerStatus = {
	description: 'A public server',
	players: { max: 20, online: 3, sample: [{ id: 'steve', name: 'steve' }] },
	version: { name: '1.21.1', protocol: 767, legacy: false },
	favicon: null,
	enforcesSecureChat: false,
	ping: 42,
}

const LOG = `[12:00:00] [main/INFO]: Loading Minecraft
[12:00:01] [main/WARN]: Reference map could not be read
[12:00:02] [Render thread/INFO]: Setting user: UiDev
[12:00:03] [Render thread/ERROR]: A made-up error, so the log has one to show
[12:00:04] [Render thread/INFO]: Created: 1024x512x4 minecraft:textures/atlas/blocks.png-atlas
`
const log = (filename: string, logType: Log['logType'] = 'infoLog'): Log => ({
	logType,
	filename,
	age: 1_767_268_800,
	output: null,
})

const screenshots = [
	'd84313e6f57dc9e7896961dbd2dfc2689d482758_350.webp',
	'6b0e58705156ba67a6d97a74b9f9ac05da69f502_350.webp',
	'b681a9e87daa53a0e85336a894db70427007149b_350.webp', // typos:ignore
	'56c4599efcb529a19aed0e118caad4178d7fd540.webp',
].map((picture, index): Screenshot => {
	const fileName = `2026-01-0${index + 1}_12.00.00.png`
	return {
		id: `survival/${fileName}`,
		instanceId: 'survival',
		instanceName: 'Cozy survival',
		fileName,
		createdAt: at(`2026-01-0${index + 1}T12:00:00Z`),
		modifiedAt: 1_767_268_800_000,
		groupId: null,
		path: `https://cdn.modrinth.com/data/AANobbMI/images/${picture}`,
	}
})

export const shared = (over: Partial<SharedInstanceAttachment> = {}): SharedInstanceAttachment => ({
	id: 'share',
	role: 'owner',
	managerId: 'me',
	serverManagerName: null,
	serverManagerIconUrl: null,
	linkedUserId: 'me',
	status: 'upToDate',
	appliedVersion: 3,
	latestVersion: 3,
	restoredFromRemote: false,
	...over,
})
/** Shared by a friend. */
export const joined = (over: Partial<SharedInstanceAttachment> = {}) =>
	survival({
		sharedInstance: shared({ role: 'member', managerId: 'steve', ...over }),
		contentLocked: true,
	})

const diffs = [
	{ ...diff, type: 'added' as const, projectName: 'Sodium', newVersionName: '0.6.0' },
	{
		...diff,
		type: 'updated' as const,
		projectName: 'Lithium',
		currentVersionName: '0.13.0',
		newVersionName: '0.14.0',
	},
	{ ...diff, type: 'removed' as const, projectName: 'Iris', currentVersionName: '1.8.8' },
]
const version = (number: number): SharedInstanceHistoryEntry => ({
	version: number,
	created: Date.UTC(2026, 11, 20 + number, 12),
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.9',
	contentCount: 6,
	diffs: number === 1 ? [] : diffs,
	configFiles: ['config/sodium-options.json'],
})

/** The one friend Modrinth's side has. */
const friends: ReadonlyArray<Friend> = [friend('jellysquid3', true)]

export const install = (status: WorkflowRun['status']): WorkflowRun => ({
	executionId: 'install',
	workflow: 'InstallExistingInstance',
	instanceId: 'survival',
	title: 'Cozy survival',
	icon: null,
	status,
	phase: 'downloading_minecraft',
	details: { type: 'minecraft', game_version: '1.21.1', loader: 'fabric' },
	progress: { current: 40, total: 100 },
})

const candidate = (path: string, type: 'directory' | 'file', defaultSelected: boolean) => ({
	path,
	type,
	disabled: false,
	defaultSelected,
	...(type === 'directory' ? { count: 4 } : { size: 21 }),
})

export type Fields = {
	/** In place of "Cozy survival". */
	readonly survival?: Instance
	readonly engine?: World['engine']
	readonly desktop?: World['desktop']
	readonly account?: World['account']
}

export const world = (over: Fields = {}): World => {
	const instances = [vanilla, over.survival ?? survival(), modpack]
	return {
		account: over.account ?? known([]),
		engine: {
			WatchInstances: () => still(instances),
			WatchContent: ({ instanceId }) => still(instanceId === 'survival' ? content : []),
			WatchContentGroups: () => still([]),
			RefreshContentUpdates: () => Effect.void,
			SyncContentFiles: () => Effect.void,
			GetLinkedModpack: ({ instanceId }) => Effect.succeed(instanceId === 'modpack' ? pack : null),
			ListLinkedModpackContent: () =>
				Effect.succeed([
					packFile('Lithium', 'mod', 'client_and_server'),
					packFile('FerriteCore', 'mod', 'client_and_server'),
					packFile("Reese's Sodium Options", 'mod', 'client_only'),
				]),
			WatchInstanceWorlds: ({ instanceId }) =>
				still(instanceId === 'survival' ? [newWorld, publicServer] : [publicServer]),
			GetInstanceProtocolVersion: () => Effect.succeed({ version: 767, legacy: false }),
			GetServerStatus: () => Effect.succeed(answer),
			ListInstanceFiles: () =>
				Effect.succeed([
					file('logs', 'directory', 1),
					file('mods', 'directory', 4),
					file('resourcepacks', 'directory', 1),
					file('saves', 'directory', 1),
					file('screenshots', 'directory', 4),
					file('shaderpacks', 'directory', 1),
					file('options.txt', 'file', 21),
				]),
			ReadInstanceFile: () => Stream.make(new TextEncoder().encode('version:3953\nfov:0.0\n')),
			GetInstanceUpload: () => Effect.succeed(null),
			ListInstanceLogs: () => Effect.succeed([log('latest.log'), log('2026-12-23-1.log.gz')]),
			GetInstanceLogOutput: () => Effect.succeed(LOG),
			WatchLiveLog: () => still({ _tag: 'Buffered' as const, output: '' }),
			WatchSharedInstanceUsers: () => still({ users: [], user_ids: [], tokens: 0 }),
			WatchSharedInstanceInvites: () => still([]),
			WatchSharedInstanceUpdatePreview: () => still(null),
			WatchSharedInstanceHistory: () => still([]),
			GetSharedHistorySettings: () => Effect.succeed({ kept: 10, entries: {} }),
			GetSystemMemory: () => Effect.succeed(16 * 1024 * 1024),
			GetRecommendedJavaVersion: () => Effect.succeed(21),
			GetJavaVersions: () => Effect.succeed([]),
			ListPackExportCandidates: () =>
				Effect.succeed([
					candidate('mods', 'directory', true),
					candidate('resourcepacks', 'directory', true),
					candidate('saves', 'directory', false),
					candidate('options.txt', 'file', true),
				]),
			...over.engine,
		},
		desktop: {
			WatchFriends: () =>
				still({ userId: 'me', friends, blocked: [], connection: 'online' as const }),
			WatchScreenshots: () => still(screenshots),
			...over.desktop,
		},
	}
}

const PAGE = '/instance/survival'
/** The page of "Cozy survival", or one of its tabs. */
export const page = (over: Fields = {}, tab = ''): State => ({
	at: `${PAGE}${tab}`,
	world: world(over),
})

export const playing: World['engine'] = {
	WatchProcesses: () =>
		still([
			{
				processId: 'game',
				instanceId: 'survival',
				instancePath: 'survival',
				instanceName: 'Cozy survival',
				startTime: DateTime.subtract(DateTime.nowUnsafe(), { seconds: 65 }),
				stop: 'ask' as const,
			},
		]),
	WatchLiveLog: () => still({ _tag: 'Buffered' as const, output: LOG }),
}

/** Shared by its owner with one friend who joined and one who was invited, and with a link. */
const mine: Fields = {
	survival: survival({ sharedInstance: shared() }),
	engine: {
		WatchSharedInstanceUsers: () =>
			still({
				users: [invited('steve', 'steve', true), invited('alex', 'alex', false)],
				user_ids: ['steve', 'alex'],
				tokens: 1,
			}),
		WatchSharedInstanceInvites: () =>
			still([{ id: 'aBcD1234', expiration: at('2027-01-01T12:00:00Z'), maxUses: 10, uses: 2 }]),
		WatchSharedInstanceHistory: () => still([version(3), version(2), version(1)]),
		GetSharedInstancePublishPreview: () =>
			Effect.succeed({ sharedInstanceId: 'share', latestVersion: 3, diffs, files: [] }),
	},
}
/** A friend's, with version 4 waiting. */
const waiting: Fields = {
	survival: joined({ status: 'updateAvailable', latestVersion: 4 }),
	engine: {
		WatchSharedInstanceUpdatePreview: () =>
			still({
				sharedInstanceId: 'share',
				currentVersion: 3,
				latestVersion: 4,
				updateAvailable: true,
				diffs,
			}),
	},
}

/** Each state of the instance pages, by the name `states.html` opens it with. */
export const INSTANCE_STATES: Readonly<Record<string, State>> = {
	instance: page(),
	'instance-vanilla': { at: '/instance/vanilla', world: world() },
	'instance-pack': { at: '/instance/modpack', world: world() },
	'instance-missing': { at: '/instance/nowhere', world: world() },
	'instance-played': page({
		survival: survival({
			lastPlayed: at('2026-12-24T12:00:00Z'),
			submittedTimePlayed: 7200,
			recentTimePlayed: 600,
		}),
	}),
	'instance-running': page({ engine: playing }),
	'instance-launching': page({ engine: { WatchLaunching: () => still(['survival']) } }),
	'instance-installing': page({
		survival: survival({ installStage: 'minecraftInstalling' }),
		engine: { WatchWorkflows: () => still([install({ _tag: 'Running' })]) },
	}),
	'instance-not-installed': page({ survival: survival({ installStage: 'notInstalled' }) }),
	'instance-long-name': page({
		survival: survival({
			name: 'The very long name of an instance that nobody wanted to shorten at all',
		}),
	}),
	'instance-blocked': page({ survival: survival({ quarantined: true, launchBlocked: true }) }),
	'instance-server-project': page({
		survival: survival({ link: { _tag: 'ServerProject', projectId: 'AANobbMI' } }),
	}),

	'instance-worlds': page({}, '/worlds'),
	'instance-worlds-empty': page({ engine: { WatchInstanceWorlds: () => still([]) } }, '/worlds'),
	'instance-worlds-core': page(
		{ account: known([home]), engine: { WatchInstanceWorlds: () => still([]) } },
		'/worlds',
	),
	'instance-worlds-many': page(
		{
			engine: {
				WatchInstanceWorlds: () =>
					still([
						newWorld,
						{
							...newWorld,
							key: 'singleplayer:Hard',
							name: 'Hardcore world',
							kind: {
								_tag: 'Singleplayer',
								path: 'Hard',
								gameMode: 'survival',
								hardcore: true,
								locked: true,
							},
						},
						{ ...newWorld, key: 'singleplayer:Hidden', name: 'Hidden', displayStatus: 'hidden' },
						publicServer,
						server(1, 'Synced server', 'synced.example.com', {
							source: 'userSynced',
							serverId: 'synced',
						}),
						server(2, 'Modded server', 'modded.example.com', { contentKind: 'modpack' }),
						server(3, 'Turned off', 'off.example.com'),
						server(4, 'Another version', 'old.example.com'),
					]),
				GetServerStatus: ({ address }) =>
					address.startsWith('off')
						? Effect.fail(new ServerUnreachable({ address, cause: null }))
						: Effect.succeed({
								...answer,
								...(address.startsWith('old') && {
									version: { name: '1.8.9', protocol: 47, legacy: false },
								}),
							}),
			},
		},
		'/worlds',
	),
	'instance-worlds-only': page(
		{ engine: { WatchInstanceWorlds: () => still([newWorld]) } },
		'/worlds',
	),
	'instance-screenshots': page({}, '/screenshots'),
	'instance-screenshots-empty': page(
		{ desktop: { WatchScreenshots: () => still([]) } },
		'/screenshots',
	),
	'instance-files': page({}, '/files'),
	'instance-logs': page({}, '/logs'),
	'instance-logs-empty': page({ engine: { ListInstanceLogs: () => Effect.succeed([]) } }, '/logs'),
	'instance-logs-running': page({ engine: playing }, '/logs'),

	'instance-share': page({}, '/share'),
	'instance-share-signed-out': page({ account: { _tag: 'SignedOut' } }, '/share'),
	'instance-share-mine': page(mine, '/share'),
	'instance-history': page(mine, '/history'),
	'instance-history-empty': page({ survival: survival({ sharedInstance: shared() }) }, '/history'),
	'instance-unpushed': page({
		...mine,
		survival: survival({ sharedInstance: shared({ status: 'stale' }) }),
	}),
	'instance-joined': page({ survival: joined() }),
	'instance-update': page(waiting),
	'instance-restored': page({
		survival: survival({ sharedInstance: shared({ restoredFromRemote: true }) }),
	}),
	'instance-wrong-account': page({ survival: joined({ linkedUserId: 'someone-else' }) }),
	'instance-unavailable': page({
		survival: joined({ status: 'error' }),
	}),
}
