/**
 * A Core's servers: the live list, making and deleting them, power, loaders, sharing, how each
 * starts and runs, and its console. A server's content, files, icon and logs are the engine's
 * calls, which take its id as the instance id.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import {
	EngineFailure,
	InvalidInput,
	ModLoader,
	Nullable,
	Num,
	Remote,
	ReleaseChannel,
} from '../engine/shared'
import { IconConfig } from '../icons'
import { ReachabilityReport } from './machine'
import {
	dangerous,
	EulaNotAccepted,
	InvalidName,
	NoPorts,
	onServer,
	owner,
	ServerBusy,
	ServerNotFound,
	StartFailed,
} from './shared'

export const JoinAddress = Schema.Struct({
	ip: Schema.String,
	port: Num.u16,
})
export type JoinAddress = typeof JoinAddress.Type

export const Net = Schema.Struct({
	/**
	 * With `port`, where players join from the internet: the router's address when it forwarded
	 * another port than the game port, otherwise the Core's.
	 */
	ip: Schema.NullOr(Schema.String),
	port: Num.u16,
	/** Where the server is on the internet, while it runs and is forwarded or public. */
	outside: Schema.NullOr(JoinAddress),
	/** The port the server listens on. */
	gamePort: Num.u16,
	/** The caller runs on the Core's own computer, where the server is at `127.0.0.1:gamePort`. */
	onThisComputer: Schema.Boolean,
})
export type Net = typeof Net.Type

export const ServerPower = Schema.Literals([
	'stopped',
	/** Until players can join: its Java starts, then its world loads. */
	'starting',
	'running',
	'stopping',
	'crashed',
	'killed',
])
export type ServerPower = typeof ServerPower.Type

export const LinkedPackState = Schema.Literals([
	'upToDate',
	'downloading',
	'pending',
	'applying',
	'failed',
])
export type LinkedPackState = typeof LinkedPackState.Type

/** The App instance a server follows, through the instance's share. */
export const LinkedInstance = Schema.Struct({
	/** The App's id for the instance. */
	id: Schema.String,
	name: Schema.String,
	state: LinkedPackState,
	error: Schema.NullOr(Schema.String),
	sharedInstanceId: Schema.NullOr(Schema.String),
	/** The version of the instance's share the server runs. */
	version: Schema.NullOr(Num.i64),
})
export type LinkedInstance = typeof LinkedInstance.Type

export const UploadedModpack = Schema.Struct({
	name: Schema.NullOr(Schema.String),
	versionNumber: Schema.NullOr(Schema.String),
})
export type UploadedModpack = typeof UploadedModpack.Type

export const ServerIcon = Schema.Struct({
	/** The image's content hash: a new icon has a new one. */
	hash: Schema.String,
	/** Set when the icon editor drew it. */
	config: Schema.NullOr(IconConfig),
})
export type ServerIcon = typeof ServerIcon.Type

/** The Modrinth pack a server runs. */
export const Upstream = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.String,
})
export type Upstream = typeof Upstream.Type

/** One server, with what it is doing now. */
export const Server = Schema.Struct({
	serverId: Schema.String,
	name: Schema.String,
	/** Null until the Core is paired. */
	ownerId: Schema.NullOr(Schema.String),
	net: Net,
	/** An install holds the server. */
	installing: Schema.Boolean,
	/** Nothing is installed yet: the server is not set up. */
	needsSetup: Schema.Boolean,
	/** Null until something is installed. */
	loader: Schema.NullOr(ModLoader),
	loaderVersion: Schema.NullOr(Schema.String),
	gameVersion: Schema.NullOr(Schema.String),
	upstream: Schema.NullOr(Upstream),
	icon: Schema.NullOr(ServerIcon),
	power: ServerPower,
	/** When its run started, while it runs. */
	runningSince: Schema.NullOr(Schema.DateTimeUtc),
	linkedInstance: Schema.NullOr(LinkedInstance),
	/**
	 * The `.mrpack` it was set up from by upload, whose files it keeps apart as a Modrinth pack's.
	 * A share cannot carry one, so the server is unlinked from it before it is shared.
	 */
	uploadedModpack: Schema.NullOr(UploadedModpack),
	/** The share it reads: its instance's when it follows one, else its own once shared. */
	sharedInstanceId: Schema.NullOr(Schema.String),
	/** Whether players can join from the internet. Null while it does not run. */
	reachability: Schema.NullOr(ReachabilityReport),
	/** Who is online. Null while it does not run. */
	players: Schema.NullOr(Schema.Array(Schema.String)),
	/** The most memory it may use. */
	memoryMb: Num.u32,
	/** The memory its Java uses now. Null while it does not run, and until measured. */
	memoryUsedMb: Schema.NullOr(Num.u32),
	/** The CPU its Java uses now, as a percent of every thread. Null until measured twice. */
	cpuPercent: Schema.NullOr(Schema.Number),
	createdAt: Schema.DateTimeUtc,
	updateChannel: ReleaseChannel,
	/** The owner accepted the Minecraft EULA for every server on this Core. */
	eulaAccepted: Schema.Boolean,
})
export type Server = typeof Server.Type

/** A line of a server's console for people. */
export const ConsoleLine = Schema.Struct({
	/** Larger for each later line, across restarts of the Core: a line read again has the same. */
	seq: Num.u64,
	text: Schema.String,
})
export type ConsoleLine = typeof ConsoleLine.Type

export const PowerAction = Schema.Literals(['start', 'stop', 'restart', 'kill'])
export type PowerAction = typeof PowerAction.Type

export const SharedServer = Schema.Struct({
	sharedInstanceId: Schema.String,
	/** Null while its first version waits for an install to end. */
	version: Schema.NullOr(Num.i64),
	restarted: Schema.Boolean,
})
export type SharedServer = typeof SharedServer.Type

/** Nothing is installed on the server, so there is nothing to share. */
export class NothingInstalled extends Schema.TaggedError<NothingInstalled>()('NothingInstalled', {
	serverId: Schema.String,
}) {
	override get message(): string {
		return 'Install Minecraft on this server before sharing it.'
	}
}

export const Startup = Schema.Struct({
	/** The Java major it runs. Null until installed. */
	javaVersion: Schema.NullOr(Num.u32),
	/** The command line it runs, as people read it. Null until installed. */
	originalInvocation: Schema.NullOr(Schema.String),
})
export type Startup = typeof Startup.Type

export const AllowedPlayer = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	operator: Schema.Boolean,
	/** Sharing the server lets them in, or they own it. */
	shared: Schema.Boolean,
})
export type AllowedPlayer = typeof AllowedPlayer.Type

export const BannedPlayer = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	reason: Schema.NullOr(Schema.String),
})
export type BannedPlayer = typeof BannedPlayer.Type

/** Who may join a server and who is banned from it, as its own files say. */
export const PlayerLists = Schema.Struct({
	/** Off, anyone who finds the server may join, except those banned. */
	whitelistOn: Schema.Boolean,
	/** On the whitelist, or an operator. */
	allowed: Schema.Array(AllowedPlayer),
	banned: Schema.Array(BannedPlayer),
})
export type PlayerLists = typeof PlayerLists.Type

/** No Minecraft account has this name. */
export class PlayerNotFound extends Schema.TaggedError<PlayerNotFound>()('PlayerNotFound', {
	player: Schema.String,
}) {
	override get message(): string {
		return `Nobody in Minecraft is called ${this.player}.`
	}
}

/** Mojang did not answer who has a name. */
export class NameLookupFailed extends Schema.TaggedError<NameLookupFailed>()(
	'NameLookupFailed',
	{},
) {
	override get message(): string {
		return 'Minecraft did not answer who that is. Try again in a moment.'
	}
}

/** `server.properties` keys the Core knows, each the file's text. */
export const KnownProperties = Schema.Struct({
	allowCheats: Nullable(Schema.String),
	allowFlight: Nullable(Schema.String),
	difficulty: Nullable(Schema.String),
	enforceWhitelist: Nullable(Schema.String),
	forceGamemode: Nullable(Schema.String),
	gamemode: Nullable(Schema.String),
	generateStructures: Nullable(Schema.String),
	generatorSettings: Nullable(Schema.String),
	hardcore: Nullable(Schema.String),
	levelSeed: Nullable(Schema.String),
	levelType: Nullable(Schema.String),
	maxPlayers: Nullable(Schema.String),
	maxTickTime: Nullable(Schema.String),
	motd: Nullable(Schema.String),
	pauseWhenEmptySeconds: Nullable(Schema.String),
	playerIdleTimeout: Nullable(Schema.String),
	requireResourcePack: Nullable(Schema.String),
	resourcePack: Nullable(Schema.String),
	resourcePackId: Nullable(Schema.String),
	resourcePackSha1: Nullable(Schema.String),
	simulationDistance: Nullable(Schema.String),
	spawnProtection: Nullable(Schema.String),
	syncChunkWrites: Nullable(Schema.String),
	viewDistance: Nullable(Schema.String),
	whiteList: Nullable(Schema.String),
})
export type KnownProperties = typeof KnownProperties.Type

export const Properties = Schema.Struct({
	known: KnownProperties,
	/** Every other key, as the file names it. */
	custom: Schema.Record(Schema.String, Schema.String),
})
export type Properties = typeof Properties.Type

export const Weekday = Schema.Literals([
	'monday',
	'tuesday',
	'wednesday',
	'thursday',
	'friday',
	'saturday',
	'sunday',
])
export type Weekday = typeof Weekday.Type

/** `HH:MM`, 24-hour, in the Core machine's local time. */
export const TimeOfDay = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/))

/** A restart at a set time, with an in-game countdown. */
export const RestartSchedule = Schema.TaggedUnion({
	Daily: { at: TimeOfDay },
	Weekly: { on: Weekday, at: TimeOfDay },
})
export type RestartSchedule = typeof RestartSchedule.Type

export const Restarts = Schema.Struct({
	/** Start the server again after a crash. */
	crash: Schema.Boolean,
	schedule: Schema.NullOr(RestartSchedule),
	/**
	 * Experimental: restart once nobody is online and the server has run this many hours, after a
	 * minute's warning in the game.
	 */
	smartAfterHours: Schema.NullOr(Num.u32),
})
export type Restarts = typeof Restarts.Type

export const Performance = Schema.Struct({
	/** The most memory Java may use. */
	memoryMb: Num.u32,
	/** The JVM flags the server starts with. */
	flags: Schema.Array(Schema.String),
	/** `flags` are the server's own rather than the Core's tuned ones. */
	customFlags: Schema.Boolean,
	restarts: Restarts,
})
export type Performance = typeof Performance.Type

export const Crash = Schema.Struct({
	at: Schema.DateTimeUtc,
	/** The console lines before the crash. */
	lastLines: Schema.String,
})
export type Crash = typeof Crash.Type

export const ServerInsight = Schema.Struct({
	/** Who is online, as the server says. */
	players: Schema.Array(Schema.String),
	/**
	 * The server says who is online, so `players` is right. Not while its world loads, nor on a
	 * Minecraft version the Core cannot ask.
	 */
	playersChecked: Schema.Boolean,
	/** The server has done nothing for 3 minutes, so it is probably frozen. */
	frozen: Schema.Boolean,
	/** The Core stopped starting the server again after 3 crashes in 10 minutes. */
	crashRestartStopped: Schema.Boolean,
	lastCrash: Schema.NullOr(Crash),
	/** Null while it does not run or has not been checked. */
	reachability: Schema.NullOr(ReachabilityReport),
})
export type ServerInsight = typeof ServerInsight.Type

const server = { serverId: Schema.String }
/** A player with the `id` a list has them by, or by name alone, whoever has it now. */
const player = { name: Schema.String, id: Nullable(Schema.String) }

export const CoreServerRpcs = RpcGroup.make(
	/** Every server on the Core, the whole list now, then again after each change. */
	Rpc.make('WatchServers', {
		success: Schema.Array(Server),
		error: Schema.Union(owner),
		stream: true,
	}),
	/** An empty server, to install a loader or a pack on. */
	Rpc.make('CreateServer', {
		payload: { name: Schema.String },
		success: Schema.Struct({ serverId: Schema.String }),
		error: Schema.Union([...owner, EulaNotAccepted, InvalidName]),
	}),
	/** Renames the server or changes the channel its pack updates from. */
	Rpc.make('EditServer', {
		payload: {
			...server,
			name: Nullable(Schema.String),
			updateChannel: Nullable(ReleaseChannel),
		},
		error: Schema.Union([...onServer, InvalidName]),
	}),
	/** A stopped server, with its world, files and backups. Its activity stays. */
	Rpc.make('DeleteServer', {
		payload: server,
		error: Schema.Union([...dangerous, ServerNotFound, ServerBusy]),
	}),
	/** Starting answers once Java runs; stopping and killing once the server has the request. */
	Rpc.make('SetPower', {
		payload: { ...server, action: PowerAction },
		error: Schema.Union([...onServer, ServerBusy, EulaNotAccepted, NoPorts, StartFailed]),
	}),
	/** Installs a loader on a stopped server, after a backup of one that had one. Answers once done. */
	Rpc.make('InstallLoader', {
		payload: {
			...server,
			loader: ModLoader,
			/** Null for the newest. */
			loaderVersion: Schema.NullOr(Schema.String),
			gameVersion: Schema.String,
		},
		error: Schema.Union([...onServer, ServerBusy, EngineFailure]),
	}),
	/** Pushes a version of the server's own share, which the first push makes. */
	Rpc.make('ShareServer', {
		payload: {
			...server,
			/** Files to send with this version. Files sent before stay unless removed. */
			filePaths: Schema.Array(Schema.String),
			removedPaths: Schema.Array(Schema.String),
			/** Restart a running server once the version is out. */
			restart: Schema.Boolean,
		},
		success: SharedServer,
		error: Schema.Union([...onServer, ServerBusy, NothingInstalled, EngineFailure]),
	}),
	/**
	 * Applies the latest version of an App instance's share, which the server follows from then
	 * on. A stopped server installs it now; a running one when it next stops, or now with
	 * `restart`.
	 */
	Rpc.make('FollowInstance', {
		payload: {
			...server,
			instanceId: Schema.String,
			instanceName: Schema.String,
			sharedInstanceId: Schema.String,
			restart: Schema.Boolean,
		},
		error: Schema.Union([...onServer, ServerBusy, EngineFailure]),
	}),
	Rpc.make('GetStartup', { payload: server, success: Startup, error: Schema.Union(onServer) }),
	/** The Java major the Core installs and runs the server on from its next start. */
	Rpc.make('SetStartup', {
		payload: {
			...server,
			/** 8, 11, 17, 21 or 25, or null for the one the Minecraft version needs. */
			javaVersion: Schema.NullOr(Num.u32),
		},
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	/** A Java of the Core machine's own for the server, or null for the Core's. */
	Rpc.make('SetJava', {
		payload: { ...server, path: Schema.NullOr(Schema.String) },
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	Rpc.make('GetProperties', {
		payload: server,
		success: Properties,
		error: Schema.Union(onServer),
	}),
	/** Writes the keys given, a null custom key removed, and answers the file as it is now. */
	Rpc.make('SetProperties', {
		payload: {
			...server,
			known: KnownProperties,
			custom: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
		},
		success: Properties,
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	/** The lists now, then again after each change the Core makes. */
	Rpc.make('WatchPlayerLists', {
		payload: server,
		success: PlayerLists,
		error: Schema.Union(onServer),
		stream: true,
	}),
	/** At once on a running server, which then sends away players who are not on it. */
	Rpc.make('SetWhitelist', {
		payload: { ...server, on: Schema.Boolean },
		error: Schema.Union([...onServer, ServerBusy]),
	}),
	Rpc.make('AllowPlayer', {
		payload: { ...server, ...player },
		error: Schema.Union([...onServer, ServerBusy, PlayerNotFound, NameLookupFailed]),
	}),
	/**
	 * They are no operator any more either. Someone the server is shared with stays off it, with any
	 * account, until they are allowed or it is shared with them again.
	 */
	Rpc.make('DisallowPlayer', {
		payload: { ...server, id: Schema.String },
		error: Schema.Union([...onServer, ServerBusy]),
	}),
	/** For someone who may join. One who is no operator any more still may. */
	Rpc.make('SetOperator', {
		payload: { ...server, id: Schema.String, on: Schema.Boolean },
		error: Schema.Union([...onServer, ServerBusy]),
	}),
	/** In game only: the server stays shared with them. */
	Rpc.make('BanPlayer', {
		payload: { ...server, ...player, reason: Schema.NullOr(Schema.String) },
		error: Schema.Union([...onServer, ServerBusy, PlayerNotFound, NameLookupFailed]),
	}),
	Rpc.make('UnbanPlayer', {
		payload: { ...server, id: Schema.String },
		error: Schema.Union([...onServer, ServerBusy]),
	}),
	Rpc.make('GetPerformance', {
		payload: server,
		success: Performance,
		error: Schema.Union(onServer),
	}),
	/** From the server's next start. */
	Rpc.make('SetMemory', {
		payload: { ...server, memoryMb: Num.u32 },
		success: Performance,
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	/** From the server's next start. Null goes back to the Core's tuned flags. */
	Rpc.make('SetFlags', {
		payload: { ...server, flags: Schema.NullOr(Schema.Array(Schema.String)) },
		success: Performance,
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	Rpc.make('SetRestarts', {
		payload: { ...server, restarts: Restarts },
		success: Performance,
		error: Schema.Union([...onServer, InvalidInput]),
	}),
	/**
	 * The console's last 200 lines for people, then each new one. A reader that falls behind
	 * misses the oldest lines it had not read.
	 */
	Rpc.make('WatchConsole', {
		payload: server,
		success: ConsoleLine,
		error: Schema.Union(onServer),
		stream: true,
	}),
	/** One line, as typed into the server console, such as `say hello`. */
	Rpc.make('SendCommand', {
		payload: { ...server, command: Schema.String },
		error: Schema.Union([...onServer, ServerBusy, InvalidInput]),
	}),
	/** What the server is doing and why it last stopped. */
	Rpc.make('GetInsight', {
		payload: server,
		success: ServerInsight,
		error: Schema.Union(onServer),
	}),
	/** Checks a running server's port again, and answers what it found. */
	Rpc.make('CheckReachability', {
		payload: server,
		success: ReachabilityReport,
		error: Schema.Union([...onServer, ServerBusy]),
	}),
).annotateRpcs(Remote, true)
