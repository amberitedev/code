import { type ListedCore, NotFound } from '@amberite/contracts/backend'
import {
	type ActionEntry,
	type Backup,
	type BackupOperation,
	type BackupsQueue,
	type DiskUsage,
	type PlayerLists,
	PROTOCOL_VERSION,
	Properties,
	type Server,
	ServerNotFound,
} from '@amberite/contracts/core'
import {
	type ContentItem,
	type ContentRow,
	FileNotFound,
	InstallFailed,
	type LinkedModpackInfo,
	type WorkflowRun,
} from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { instance } from '../playing/testInstance.ts'
import { withNames } from './names.ts'
import { still, type World } from './world.ts'

export type State = { readonly at: string; readonly world: World }

const at = (iso: string) => DateTime.makeUnsafe(iso)

export const home: ListedCore = {
	id: 'home',
	name: 'Home',
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-01-01T12:00:00Z',
	lastSeen: '2026-12-24T12:00:00Z',
}

export const known = (cores: ReadonlyArray<ListedCore>): World['account'] => ({
	_tag: 'Known',
	user: {
		id: 'me',
		username: 'ui-dev',
		displayName: null,
		avatarUrl: null,
		bio: null,
		created: '2026-01-01T12:00:00Z',
		role: 'developer',
		allowFriendRequests: true,
	},
	minecraftAccounts: [{ id: '853c80ef3c3749fdaa49938b674adae6', name: 'jeb_', main: true }],
	preferences: {},
	cores,
	shares: [],
})

const server = (serverId: string, name: string, fields: Partial<Server> = {}): Server => ({
	serverId,
	name,
	ownerId: 'me',
	net: {
		ip: `${serverId}.modrinth.gg`,
		port: 25565,
		outside: null,
		gamePort: 25565,
		onThisComputer: false,
	},
	installing: false,
	needsSetup: false,
	loader: 'fabric',
	loaderVersion: '0.16.9',
	gameVersion: '1.21.1',
	upstream: null,
	icon: null,
	power: 'stopped',
	runningSince: null,
	linkedInstance: null,
	uploadedModpack: null,
	sharedInstanceId: null,
	reachability: null,
	players: null,
	memoryMb: 4096,
	memoryUsedMb: null,
	cpuPercent: null,
	createdAt: at('2026-01-01T12:00:00Z'),
	updateChannel: 'release',
	eulaAccepted: true,
	...fields,
})

const running = (fields: Partial<Server> = {}) =>
	server('running', 'Running server', {
		power: 'running',
		runningSince: DateTime.subtract(DateTime.nowUnsafe(), { seconds: 65 }),
		players: [],
		memoryUsedMb: 2048,
		cpuPercent: 30,
		...fields,
	})
const fresh = server('new', 'New server', {
	needsSetup: true,
	loader: null,
	loaderVersion: null,
	gameVersion: null,
})
const stopped = server('stopped', 'Stopped server')

const disk: DiskUsage = {
	total: 536_870_912_000,
	free: 107_374_182_400,
	servers: [
		{
			id: 'running',
			name: 'Running server',
			world: 1_288_490_188,
			otherFiles: 100_000_000,
			backups: 52_428_800,
			backupCount: 1,
			oldestBackup: at('2026-12-24T09:00:00Z'),
			oldBackups: 0,
			oldBackupIds: [],
		},
	],
	content: {
		uniqueBytes: 0,
		sharedBytes: 0,
		unusedCacheBytes: 0,
		estimatedSavedBytes: 0,
		privateCopyBytes: 0,
		cacheLimitBytes: 0,
	},
	shared: 0,
}

const LOG = [
	'[12:00:00] [ServerMain/INFO]: Starting minecraft server version 1.21.1',
	'[12:00:01] [Server thread/WARN]: A made-up warning, so the log has one to show',
	'[12:00:02] [Server thread/INFO]: Preparing level "world"',
	'[12:00:03] [Server thread/INFO]: Done (3.000s)! For help, type "help"',
]

const beforeUpdate: Backup = {
	id: 'before',
	name: 'Before the update',
	createdAt: at('2026-12-24T09:00:00Z'),
	status: 'done',
	size: 52_428_800,
	automated: false,
	rotatesAt: null,
	history: [],
}
const queue = (fields: Partial<BackupsQueue> = {}): BackupsQueue => {
	const backups = fields.backups ?? [beforeUpdate]
	return {
		activeOperations: [],
		options: { splitAutomatic: 5, splitManual: 10, limit: 15, interval: 24 },
		nextAutoBackupAt: at('2026-12-25T09:00:00Z'),
		manualCount: backups.filter(({ automated }) => !automated).length,
		autoCount: backups.filter(({ automated }) => automated).length,
		...fields,
		backups,
	}
}

/** What last happened to a backup, for the banner that tells of it. */
const operation = (
	operationType: BackupOperation['operationType'],
	state: BackupOperation['state'],
	error: string | null = null,
): BackupOperation => ({
	operationType,
	operationId: 7,
	state,
	scheduledFor: at('2026-12-24T09:00:00Z'),
	startedAt: at('2026-12-24T09:00:00Z'),
	completedAt: state === 'ongoing' ? null : at('2026-12-24T09:01:00Z'),
	error,
	shouldPrompt: true,
	user: null,
})
const ended = (...args: Parameters<typeof operation>) =>
	queue({ backups: [{ ...beforeUpdate, history: [operation(...args)] }] })
const active = (operationType: BackupOperation['operationType'], progress: number | null) =>
	queue({
		activeOperations: [
			{
				backupId: 'before',
				operationType,
				operationId: 7,
				scheduledFor: at('2026-12-24T09:00:00Z'),
				startedAt: progress === null ? null : at('2026-12-24T09:00:00Z'),
				progress,
				user: null,
			},
		],
	})
const backup = (id: string, name: string, automated: boolean): Backup => ({
	...beforeUpdate,
	id,
	name,
	automated,
	createdAt: at(`2026-12-${id}T09:00:00Z`),
	rotatesAt: automated ? at('2026-12-28T09:00:00Z') : null,
})
const manyBackups = [
	backup('23', 'Backup #12', false),
	backup('22', 'Automatic backup', true),
	backup('21', 'Before the big mountain base with the very long name', false),
	backup('20', 'Automatic backup', true),
]

const install = (status: WorkflowRun['status'], progress: number): WorkflowRun => ({
	executionId: 'install',
	workflow: 'InstallExistingInstance',
	instanceId: 'running',
	title: '',
	icon: null,
	status,
	phase: 'downloading_minecraft',
	details: { type: 'minecraft', game_version: '1.21.1', loader: 'fabric' },
	progress: { current: progress, total: 100 },
})

/** Lithium, Fabric API and FerriteCore: the mods `modrinth-ui-dev` puts on its running server. */
const mods = (
	[
		['gvQqBUqZ', 'N08Z8wog', 'lithium-fabric-0.15.4+mc1.21.1.jar'],
		['P7dR8mSH', 'xAFIszFy', 'fabric-api-0.116.19+1.21.1.jar'],
		['uXXizFIs', 'sOzRw3CG', 'ferritecore-7.0.3-fabric.jar'],
	] as const
)
	.map(([projectId, versionId, name], index): ContentRow => ({
		path: `mods/${name}`,
		file_name: name,
		hash: `${index}`.repeat(40),
		size: 1_048_576,
		enabled: true,
		locked: false,
		project_type: 'mod',
		project_id: projectId,
		version_id: versionId,
		update_version_id: null,
		modified: '2026-01-01T12:00:00Z',
		source_kind: 'local',
		embedded_metadata: null,
		server: {
			installed: true,
			disabled_server: false,
			disabled_player: false,
			sides_unlocked: false,
			server_override: false,
		},
	}))
	.map(withNames)
/** The same mods, two of them an older version than Modrinth has. */
const outdated = mods
	.map((row, index): ContentRow => {
		const older = ['XQJtuOTA', '5SwzqWUu'][index]
		return older === undefined
			? row
			: { ...row, version_id: older, update_version_id: row.version_id }
	})
	.map(withNames)

export const pack: LinkedModpackInfo = {
	project: {
		id: '1KVo5zza',
		projectType: 'modpack',
		team: 'team',
		title: 'Fabulously Optimized',
		description:
			'Beautiful graphics, speedy performance and familiar features in a simple package.',
		body: '',
		iconUrl:
			'https://cdn.modrinth.com/data/1KVo5zza/a39a1c98b424bcd29aaf3141c4f1589b2fdb51f8_96.webp',
		status: 'approved',
		clientSide: 'required',
		serverSide: 'optional',
		categories: ['fabric', 'optimization'],
		additionalCategories: [],
		loaders: ['fabric'],
		gameVersions: ['1.21.1'],
		versions: [],
		downloads: 9_000_000,
		followers: 4000,
		license: { id: 'BSD-3-Clause', name: 'BSD 3-Clause', url: null },
		gallery: [],
		published: at('2024-01-01T12:00:00Z'),
		updated: at('2026-01-01T12:00:00Z'),
	},
	version: {
		id: 'x',
		projectId: '1KVo5zza',
		authorId: 'author',
		name: '15.0.0',
		versionNumber: '15.0.0',
		versionType: 'release',
		status: 'listed',
		featured: false,
		datePublished: at('2026-01-01T12:00:00Z'),
		downloads: 1000,
		loaders: ['fabric'],
		gameVersions: ['1.21.1'],
		dependencies: [],
		files: [],
	},
	owner: null,
	has_update: false,
	update_version_id: null,
	update_version: null,
}
export const packFile = (
	name: string,
	type: ContentItem['project_type'],
	environment: ContentItem['environment'],
): ContentItem => ({
	id: name,
	file_name: `${name}.jar`,
	file_path: `mods/${name}.jar`,
	size: 1_048_576,
	enabled: true,
	locked: false,
	project_type: type,
	project: {
		id: name,
		slug: name,
		title: name,
		icon_url: null,
		license: pack.project.license,
		categories: [],
		additional_categories: [],
	},
	version: { id: name, version_number: '1.0.0', file_name: `${name}.jar`, date_published: null },
	environment,
	owner: { id: 'author', name: 'Author', avatar_url: null, type: 'user' },
	has_update: false,
	update_version_id: null,
	date_added: null,
	source_kind: 'modrinth_modpack',
	embedded_metadata: null,
	server: {
		installed: environment !== 'client_only',
		disabled_server: environment === 'client_only',
		disabled_player: false,
		sides_unlocked: false,
		server_override: false,
	},
})
const packFiles = [
	packFile('Lithium', 'mod', 'client_and_server'),
	packFile('Sodium', 'mod', 'client_only'),
	packFile('Fresh Animations', 'resourcepack', 'client_only'),
]

export const file = (name: string, type: 'file' | 'directory', size: number) => ({
	name,
	type,
	path: `/${name}`,
	modified: 1_767_268_800,
	created: 1_767_268_800,
	size: type === 'file' ? size : null,
	count: type === 'directory' ? size : null,
	readOnly: false,
})
const files = [
	file('logs', 'directory', 1),
	file('mods', 'directory', 3),
	file('world', 'directory', 1),
	file('eula.txt', 'file', 10),
	file('server.properties', 'file', 35),
]

export const invited = (id: string, username: string, joined: boolean) => ({
	id,
	username,
	displayName: null,
	avatarUrl: null,
	joinedAt: joined ? '2026-12-20T12:00:00Z' : null,
	lastPlayed: joined ? '2026-12-23T12:00:00Z' : null,
	joinType: joined ? ('link' as const) : ('invite' as const),
})

export const friend = (username: string, online: boolean) => ({
	userId: username,
	username,
	displayName: null,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T12:00:00Z',
	presence: online ? { playing: null } : null,
})

const activity = (id: number, action: ActionEntry['action']): ActionEntry => ({
	id,
	actor: { _tag: 'User', userId: 'me' },
	action,
	level: 'info',
	serverId: 'running',
	at: at(`2026-12-24T0${id}:00:00Z`),
})

const allowed = (name: string, id = name) => ({ id, name, operator: false, shared: false })

/** Who may join, by accounts that have a skin: the owner alone, or with `others`. */
const players = (others: Partial<PlayerLists> = {}): PlayerLists => ({
	whitelistOn: true,
	banned: [],
	...others,
	allowed: [
		{ ...allowed('jeb_', '853c80ef-3c37-49fd-aa49-938b674adae6'), operator: true, shared: true },
		...(others.allowed ?? []),
	],
})
const somePlayers = players({
	allowed: [
		{ ...allowed('Steve', '8667ba71-b85a-4004-af54-457a9734eed7'), operator: true },
		{ ...allowed('Dinnerbone', '61699b2e-d327-4a01-9f1e-0ea8c3f06bc6'), shared: true },
		{ ...allowed('Grumm', 'e6b5c088-0680-44df-9e1b-9bf11792291b'), shared: true },
		allowed('Alex', 'ec561538-f3fd-461d-aff5-086b22154bce'),
		allowed('MHF_Alex', '6ab43178-89fd-4905-97f6-0f67d9d76fd9'),
	],
	banned: [{ id: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Notch', reason: 'griefing' }],
})
const access = (lists: PlayerLists) =>
	page(
		{
			servers: [running({ players: ['jeb_', 'Dinnerbone', 'Alex'] })],
			core: { WatchPlayerLists: () => still(lists) },
		},
		'/access',
	)

type Fields = {
	readonly servers?: ReadonlyArray<Server>
	readonly backups?: BackupsQueue
	readonly installs?: ReadonlyArray<WorkflowRun>
	readonly core?: World['core']
	readonly backend?: World['backend']
	readonly engine?: World['engine']
	readonly desktop?: World['desktop']
	readonly reach?: World['reach']
	readonly account?: World['account']
}

const properties = Schema.decodeSync(Properties)({
	known: {
		motd: 'Running server',
		maxPlayers: '20',
		difficulty: 'normal',
		gamemode: 'survival',
	},
	custom: {},
})

/** The account's one Core, with `servers` on it. */
const world = (fields: Fields = {}): World => ({
	account: fields.account ?? known([home]),
	reach: fields.reach ?? 'online',
	core: {
		WatchServers: () => still(fields.servers ?? [fresh, running(), stopped]),
		WatchBackups: () => still(fields.backups ?? queue()),
		WatchWorkflows: () => still(fields.installs ?? []),
		// A Core has an instance per server, with no game version until it is set up.
		WatchInstances: () =>
			still(
				(fields.servers ?? [fresh, running(), stopped]).map(
					({ serverId, name, loader, gameVersion }) =>
						instance(serverId, {
							name,
							loader: loader ?? 'vanilla',
							gameVersion: gameVersion ?? '',
						}),
				),
			),
		WatchPlayerLists: () => still(players()),
		WatchContent: () => still(mods),
		WatchContentGroups: () => still([]),
		RefreshContentUpdates: () => Effect.void,
		WatchConsole: () =>
			Stream.concat(Stream.fromIterable(LOG.map((text, seq) => ({ seq, text }))), Stream.never),
		ListInstanceLogs: () =>
			Effect.succeed([
				{ logType: 'infoLog', filename: '2026-12-23-1.log', age: 1_767_268_800, output: null },
			]),
		GetInstanceLogOutput: () => Effect.succeed(LOG.join('\n')),
		GetLinkedModpack: () => Effect.succeed(null),
		ListInstanceFiles: () => Effect.succeed(files),
		ReadInstanceFile: () => Stream.make(new TextEncoder().encode('motd=Running server\n')),
		GetInstanceUpload: () => Effect.succeed(null),
		GetStartup: () => Effect.succeed({ javaVersion: 21, originalInvocation: null }),
		GetProperties: () => Effect.succeed(properties),
		GetPerformance: () =>
			Effect.succeed({
				memoryMb: 4096,
				flags: [],
				customFlags: false,
				restarts: { crash: true, schedule: null, smartAfterHours: null },
			}),
		GetDiskUsage: () => Effect.succeed(disk),
		GetStorage: () =>
			Effect.succeed({
				enabled: true,
				cap: 10_737_418_240,
				egressCap: 10_737_418_240,
				used: 1_073_741_824,
				free: 107_374_182_400,
				egressToday: 0,
				service: true,
				versions: 2,
			}),
		ListActivity: () => Effect.succeed({ entries: [], nextOffset: null, users: {} }),
		CheckHealth: () =>
			Effect.succeed({ protocol: PROTOCOL_VERSION, version: '0.1.0', coreId: 'home' }),
		...fields.core,
	},
	backend: {
		ListPlayers: () => Effect.succeed({ users: [], tokens: 0, links: [] }),
		...fields.backend,
	},
	engine: fields.engine ?? {},
	desktop: fields.desktop ?? {},
})

const LIST = '/hosting/manage'
const PAGE = `${LIST}/running`

/** The running server's page, or one of its tabs, with `fields` in place of the plain world's. */
const page = (fields: Fields = {}, tab = '') => ({ at: `${PAGE}${tab}`, world: world(fields) })
/** The page of the one server, on a Modrinth modpack. */
const withPack = (fields: Partial<Server>) =>
	page({
		servers: [running({ upstream: { projectId: pack.project.id, versionId: 'x' }, ...fields })],
		core: { GetLinkedModpack: () => Effect.succeed(pack) },
	})
/** The page of the one server with `fields`. */
const only = (fields: Partial<Server>, tab = '') => page({ servers: [running(fields)] }, tab)
const onlyWithPack = (fields: Partial<Server>) =>
	page(
		{
			servers: [running(fields)],
			core: { ListLinkedModpackContent: () => Effect.succeed(packFiles) },
		},
		'/content',
	)
const off = { runningSince: null, players: null, memoryUsedMb: null, cpuPercent: null }

/** A server whose share one person joined and one was invited to, with a link that works. */
const sharedWith = {
	servers: [running({ sharedInstanceId: 'share' })],
	backend: {
		ListPlayers: () =>
			Effect.succeed({
				users: [invited('steve', 'steve', true), invited('alex', 'alex', false)],
				tokens: 1,
				links: [{ id: 'aBcD1234', expiration: '2027-01-01T12:00:00Z', maxUses: 10, uses: 0 }],
			}),
	},
	desktop: {
		WatchFriends: () =>
			still({
				userId: 'me',
				friends: [friend('jellysquid3', true)],
				blocked: [],
				connection: 'online' as const,
			}),
	},
}

export const diff = {
	projectId: null,
	projectName: null,
	fileName: null,
	currentVersionName: null,
	newVersionName: null,
}

/** Each state of the Servers pages, by the name `states.html` opens it with. */
export const SERVER_STATES: Readonly<Record<string, State>> = {
	servers: { at: LIST, world: world() },
	'servers-empty': { at: LIST, world: world({ servers: [] }) },
	'servers-no-core': { at: LIST, world: world({ account: known([]) }) },
	'servers-signed-out': { at: LIST, world: world({ account: { _tag: 'SignedOut' } }) },
	'servers-loading': { at: LIST, world: world({ core: { WatchServers: () => Stream.never } }) },
	'servers-unreachable': {
		at: LIST,
		world: world({ reach: 'offline', core: { WatchServers: () => Stream.never } }),
	},
	'servers-last-seen': { at: LIST, world: world({ reach: 'offline' }) },
	'servers-long-names': {
		at: LIST,
		world: world({
			servers: [
				running({ name: 'The very long name of a server that nobody wanted to shorten at all' }),
				stopped,
			],
		}),
	},
	'servers-pack': {
		at: LIST,
		world: world({ servers: [running({ upstream: { projectId: '1KVo5zza', versionId: 'x' } })] }),
	},

	new: { at: `${LIST}/new`, world: world() },
	missing: { at: `${LIST}/nowhere`, world: world() },
	'browse-setup': { at: '/browse/modpack?i=new&core=home&from=onboarding', world: world() },
	'browse-setup-mods': { at: '/browse/mod?i=new&core=home&from=onboarding', world: world() },
	'browse-reset': { at: '/browse/modpack?i=stopped&core=home&from=reset-server', world: world() },
	'browse-server': { at: '/browse/mod?i=running&core=home', world: world() },
	'project-server': { at: '/project/sodium?i=running&core=home', world: world() },
	'project-server-installed': {
		at: '/project/fabric-api?i=running&core=home',
		world: world(),
	},
	'project-setup': { at: '/project/lithium?i=new&core=home&from=onboarding', world: world() },

	overview: page(),
	'overview-stopped': only({ power: 'stopped', ...off }),
	'overview-stopped-no-output': page({
		servers: [running({ power: 'stopped', ...off })],
		core: { WatchConsole: () => Stream.never },
	}),
	'overview-starting': only({ power: 'starting', ...off }),
	'overview-stopping': only({ power: 'stopping', runningSince: null }),
	'overview-crashed': only({ power: 'crashed', ...off }),
	'overview-pack': withPack({}),
	'overview-pack-stopped': withPack({ power: 'stopped', runningSince: null }),
	'overview-offline': page({ reach: 'offline' }),
	'overview-installing': page({
		servers: [running({ power: 'stopped', installing: true, ...off })],
		installs: [install({ _tag: 'Running' }, 40)],
	}),
	'overview-install-failed': page({
		servers: [running({ power: 'stopped', ...off })],
		installs: [
			install(
				{
					_tag: 'Failed',
					error: new InstallFailed({
						phase: 'downloading_minecraft',
						kind: 'network',
						cause: null,
					}),
				},
				40,
			),
		],
	}),
	'banner-backup-queued': page({ backups: active('create', null) }),
	'banner-backup-running': page({ backups: active('create', 0.4) }),
	'banner-backup-failed': page({ backups: ended('create', 'failed', 'No space left on device') }),
	'banner-backup-done': page({ backups: ended('create', 'completed') }),
	'banner-backup-cancelled': page({ backups: ended('create', 'cancelled') }),
	'banner-restore-running': page({ backups: active('restore', 0.4) }),
	'banner-restore-done': page({ backups: ended('restore', 'completed') }),
	'banner-restore-failed': page({ backups: ended('restore', 'failed', 'The file is damaged') }),
	'banner-stack': page({
		backups: queue({
			...active('create', 0.4),
			backups: [
				beforeUpdate,
				{ ...manyBackups[0]!, history: [{ ...operation('restore', 'failed'), operationId: 8 }] },
				{ ...manyBackups[2]!, history: [{ ...operation('create', 'completed'), operationId: 9 }] },
			],
		}),
	}),

	play: page({}, '/play'),
	'play-loading': page(
		{
			servers: [running({ sharedInstanceId: 'share' })],
			backend: { ListPlayers: () => Effect.never },
		},
		'/play',
	),
	'play-unreadable': page(
		{
			servers: [running({ sharedInstanceId: 'share' })],
			backend: { ListPlayers: () => Effect.fail(NotFound.of('core')) },
		},
		'/play',
	),
	'play-invited': page(sharedWith, '/play'),
	unshared: page({
		...sharedWith,
		core: {
			GetSharedInstancePublishPreview: () =>
				Effect.succeed({
					sharedInstanceId: 'share',
					latestVersion: 3,
					diffs: [
						{ ...diff, type: 'added' as const, projectName: 'Sodium', newVersionName: '0.6.0' },
						{
							...diff,
							type: 'updated' as const,
							projectName: 'Lithium',
							currentVersionName: '0.13.0',
							newVersionName: '0.14.0',
						},
					],
					files: [],
				}),
		},
	}),

	content: page({}, '/content'),
	'content-empty': page({ core: { WatchContent: () => still([]) } }, '/content'),
	'content-updates': page({ core: { WatchContent: () => still(outdated) } }, '/content'),
	'content-pack': page(
		{
			servers: [running({ upstream: { projectId: '1KVo5zza', versionId: 'x' } })],
			core: {
				GetLinkedModpack: () => Effect.succeed(pack),
				ListLinkedModpackContent: () => Effect.succeed(packFiles),
			},
		},
		'/content',
	),
	'content-instance': onlyWithPack({
		linkedInstance: {
			id: 'mine',
			name: 'Cozy survival',
			state: 'upToDate',
			error: null,
			sharedInstanceId: 'share',
			version: 3,
		},
		sharedInstanceId: 'share',
	}),
	'content-instance-pending': onlyWithPack({
		linkedInstance: {
			id: 'mine',
			name: 'Cozy survival',
			state: 'pending',
			error: null,
			sharedInstanceId: 'share',
			version: 3,
		},
		sharedInstanceId: 'share',
	}),
	'content-uploaded': onlyWithPack({
		uploadedModpack: { name: 'My pack', versionNumber: '1.2.0' },
	}),

	files: page({}, '/files'),
	'files-empty': page({ core: { ListInstanceFiles: () => Effect.succeed([]) } }, '/files'),
	'files-missing': page(
		{ core: { ListInstanceFiles: () => Effect.fail(new FileNotFound({ path: '/gone' })) } },
		'/files',
	),

	backups: page({}, '/backups'),
	'backups-stopped': page({ servers: [running({ power: 'stopped', ...off })] }, '/backups'),
	'backups-empty': page({ backups: queue({ backups: [] }) }, '/backups'),
	'backups-many': page({ backups: queue({ backups: manyBackups }) }, '/backups'),
	'backups-many-stopped': page(
		{
			servers: [running({ power: 'stopped', ...off })],
			backups: queue({ backups: manyBackups }),
		},
		'/backups',
	),
	'backups-full': page(
		{
			backups: queue({
				backups: manyBackups,
				options: { splitAutomatic: 0, splitManual: 2, limit: 15, interval: 24 },
				nextAutoBackupAt: null,
			}),
		},
		'/backups',
	),
	'backups-running': page({ backups: active('create', 0.4) }, '/backups'),
	'backups-unreadable': page(
		{ core: { WatchBackups: () => Stream.fail(new ServerNotFound({ serverId: 'running' })) } },
		'/backups',
	),

	activity: page(
		{
			core: {
				ListActivity: () =>
					Effect.succeed({
						entries: [
							activity(6, { _tag: 'ServerStarted' }),
							activity(5, { _tag: 'ConsoleCommandExecuted', command: 'say hello' }),
							activity(4, { _tag: 'BackupCreated', id: 'before' }),
							activity(3, { _tag: 'SettingsChanged' }),
							activity(2, { _tag: 'ServerCreated' }),
						],
						nextOffset: null,
						users: { me: { username: 'ui-dev', avatarUrl: null } },
					}),
			},
		},
		'/access',
	),
	'activity-empty': page({}, '/access'),
	access: access(somePlayers),
	'access-whitelist-off': access({ ...somePlayers, whitelistOn: false }),
	'access-many': access(
		players({
			allowed: Array.from({ length: 24 }, (_, index) =>
				['Alex', 'Ari', 'Efe', 'Kai', 'Makena', 'Noor', 'Sunny', 'Zuri'].map((name) => ({
					...allowed(index === 0 ? name : `${name}${index}`),
					shared: index % 3 === 0,
					operator: index === 1 && name < 'C',
				})),
			).flat(),
		}),
	),
	'access-unreadable': page(
		{ core: { WatchPlayerLists: () => Stream.fail(new ServerNotFound({ serverId: 'running' })) } },
		'/access',
	),
	'access-log': page(
		{
			core: {
				WatchPlayerLists: () => still(somePlayers),
				ListActivity: () =>
					Effect.succeed({
						entries: [
							activity(9, { _tag: 'OperatorRemoved', name: 'Alex' }),
							activity(8, { _tag: 'OperatorAdded', name: 'Steve' }),
							activity(7, { _tag: 'PlayerUnbanned', name: 'Dinnerbone' }),
							activity(6, { _tag: 'PlayerBanned', name: 'Notch' }),
							activity(5, { _tag: 'PlayerDisallowed', name: 'Alex' }),
							activity(4, { _tag: 'PlayerAllowed', name: 'Dinnerbone' }),
							activity(3, { _tag: 'WhitelistTurnedOn' }),
							activity(2, { _tag: 'WhitelistTurnedOff' }),
						],
						nextOffset: null,
						users: { me: { username: 'ui-dev', avatarUrl: null } },
					}),
			},
		},
		'/access',
	),
	history: page(
		{
			servers: [running({ sharedInstanceId: 'share' })],
			core: { WatchSharedInstanceHistory: () => still([]) },
		},
		'/history',
	),
}
