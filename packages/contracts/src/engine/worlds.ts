/** A player's instance's singleplayer worlds and server list, and pinging a server. */
import { LiveMap } from '@rsfx/effect'
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { Forbidden, hostPath, InstanceNotFound, NotForThisKind, Num, SessionEnded } from './shared'

export const WorldType = Schema.Literals(['singleplayer', 'server'])
export type WorldType = typeof WorldType.Type

export const DisplayStatus = Schema.Literals(['normal', 'hidden', 'favorite'])
export type DisplayStatus = typeof DisplayStatus.Type

export const ServerPackStatus = Schema.Literals(['enabled', 'disabled', 'prompt'])
export type ServerPackStatus = typeof ServerPackStatus.Type

export const GameMode = Schema.Literals(['survival', 'creative', 'adventure', 'spectator'])
export type GameMode = typeof GameMode.Type

export const SingleplayerWorld = Schema.Struct({
	name: Schema.String,
	/** The world's folder in `saves`. */
	path: Schema.String,
	lastPlayed: Schema.NullOr(Schema.DateTimeUtc),
	/** A file path or a URL. */
	icon: Schema.NullOr(hostPath()),
	displayStatus: DisplayStatus,
	gameMode: GameMode,
	hardcore: Schema.Boolean,
	locked: Schema.Boolean,
})
export type SingleplayerWorld = typeof SingleplayerWorld.Type

/** Where a server list entry comes from. Only a synced server can be desynced. */
export const ServerSource = Schema.Literals([
	'userSynced',
	'modpack',
	'linkedServerProject',
	'localDesynced',
])
export type ServerSource = typeof ServerSource.Type

export const WorldKind = Schema.TaggedUnion({
	Singleplayer: {
		/** The world's folder in `saves`. */
		path: Schema.String,
		gameMode: GameMode,
		hardcore: Schema.Boolean,
		locked: Schema.Boolean,
	},
	Server: {
		/** Its place in the list, which the server calls name it by. */
		index: Num.u32,
		/** A synced server's id; `null` for a server only this instance has. */
		serverId: Schema.NullOr(Schema.String),
		source: ServerSource,
		address: Schema.String,
		packStatus: ServerPackStatus,
		projectId: Schema.NullOr(Schema.String),
		contentKind: Schema.NullOr(Schema.String),
	},
})
export type WorldKind = typeof WorldKind.Type

/** A row of an instance's worlds list: a singleplayer world or an entry of its server list. */
export const InstanceWorld = Schema.Struct({
	/** `singleplayer:<folder>` or `server:<index>`, which the list keys the row by. */
	key: Schema.String,
	name: Schema.String,
	/** For a server, when this machine last joined it. */
	lastPlayed: Schema.NullOr(Schema.DateTimeUtc),
	/** A file path or a URL. */
	icon: Schema.NullOr(hostPath()),
	displayStatus: DisplayStatus,
	kind: WorldKind,
})
export type InstanceWorld = typeof InstanceWorld.Type

export const ProtocolVersion = Schema.Struct({ version: Num.u32, legacy: Schema.Boolean })
export type ProtocolVersion = typeof ProtocolVersion.Type

export const ServerPlayer = Schema.Struct({ id: Schema.String, name: Schema.String })

export const ServerPlayers = Schema.Struct({
	max: Num.i32,
	online: Num.i32,
	sample: Schema.Array(ServerPlayer),
})

export const ServerVersion = Schema.Struct({
	name: Schema.String,
	protocol: Num.i32,
	legacy: Schema.Boolean,
})

/** What a Minecraft server answers a ping with. */
export const ServerStatus = Schema.Struct({
	/** The server's message of the day: text or a chat component. */
	description: Schema.optionalKey(Schema.Unknown),
	players: Schema.NullOr(ServerPlayers),
	version: Schema.NullOr(ServerVersion),
	favicon: Schema.NullOr(Schema.String),
	enforcesSecureChat: Schema.Boolean,
	/** Milliseconds. */
	ping: Schema.NullOr(Num.i64),
})
export type ServerStatus = typeof ServerStatus.Type

export const DesyncServerMode = Schema.Literals([
	'keepInOtherInstances',
	'removeFromOtherInstances',
])
export type DesyncServerMode = typeof DesyncServerMode.Type

// A world in these errors is the name the caller sent.

/** The name is not one folder in `saves`. */
export class InvalidWorldName extends Schema.TaggedError<InvalidWorldName>()('InvalidWorldName', {
	world: Schema.String,
}) {
	override get message(): string {
		return `"${this.world}" is not the name of a world.`
	}
}

export class WorldNotFound extends Schema.TaggedError<WorldNotFound>()('WorldNotFound', {
	world: Schema.String,
}) {
	override get message(): string {
		return `There is no world ${this.world}.`
	}
}

/** Minecraft has the world open, so it cannot be changed. It may pass once the game closes it. */
export class WorldInUse extends Schema.TaggedError<WorldInUse>()('WorldInUse', {
	world: Schema.String,
}) {
	override get message(): string {
		return `${this.world} is open in Minecraft. Close it and try again.`
	}
}

/** The folder has no readable `level.dat`, so it is not a world the game can open. */
export class InvalidWorld extends Schema.TaggedError<InvalidWorld>()('InvalidWorld', {
	world: Schema.String,
	cause: Schema.Defect(),
}) {
	override get message(): string {
		return `${this.world} is damaged: its level.dat cannot be read.`
	}
}

/** The address is not a host with an optional port. */
export class InvalidServerAddress extends Schema.TaggedError<InvalidServerAddress>()(
	'InvalidServerAddress',
	{ address: Schema.String },
) {
	override get message(): string {
		return `"${this.address}" is not a server address.`
	}
}

/** The address is fine, but the server did not answer a ping as Minecraft's servers do. */
export class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()(
	'ServerUnreachable',
	{ address: Schema.String, cause: Schema.Defect() },
) {
	override get message(): string {
		return `${this.address} did not answer.`
	}
}

/** Minecraft's version list or the game's files are not there, and could not be fetched. */
export class VersionDataUnavailable extends Schema.TaggedError<VersionDataUnavailable>()(
	'VersionDataUnavailable',
	{ cause: Schema.Defect() },
) {
	override get message(): string {
		return "Minecraft's version data could not be loaded."
	}
}

/** The instance's `servers.dat` is not a server list. */
export class InvalidServerList extends Schema.TaggedError<InvalidServerList>()(
	'InvalidServerList',
	{ cause: Schema.Defect() },
) {
	override get message(): string {
		return "The instance's servers.dat is damaged."
	}
}

/** There is no server a caller may change at this place in the list. */
export class ServerNotFound extends Schema.TaggedError<ServerNotFound>()('ServerNotFound', {
	index: Num.u32,
}) {
	override get message(): string {
		return `There is no server at place ${this.index} to change.`
	}
}

/** The instance does not take part in server syncing. */
export class InstanceNotSyncing extends Schema.TaggedError<InstanceNotSyncing>()(
	'InstanceNotSyncing',
	{ instanceId: Schema.String },
) {
	override get message(): string {
		return 'This instance does not sync its servers.'
	}
}

/** No server the instance syncs has this id. */
export class SyncedServerNotFound extends Schema.TaggedError<SyncedServerNotFound>()(
	'SyncedServerNotFound',
	{ serverId: Schema.String },
) {
	override get message(): string {
		return `There is no synced server ${this.serverId}.`
	}
}

const World = {
	instanceId: Schema.String,
	/** The world's folder in `saves`. */
	world: Schema.String,
}
const Server = { instanceId: Schema.String, index: Num.u32 }

/** Every call on one instance can be refused by the host's access check. */
const access = [SessionEnded, Forbidden, InstanceNotFound] as const

/** Pinging an address, which belongs to no instance. Only the engine's owner may ask. */
export const WorldRpcs = RpcGroup.make(
	Rpc.make('GetServerStatus', {
		payload: { address: Schema.String, protocolVersion: Schema.NullOr(ProtocolVersion) },
		success: ServerStatus,
		error: Schema.Union([SessionEnded, Forbidden, InvalidServerAddress, ServerUnreachable]),
	}),
)

/**
 * A player's singleplayer worlds and server list. Each call fails only with its own errors;
 * anything else is a defect. A server has neither, so an engine answers every call for a server
 * with `NotForThisKind`.
 */
export const InstanceWorldRpcs = RpcGroup.make(
	/** The instance's worlds and servers, live: every row, then each change. */
	Rpc.make('WatchInstanceWorlds', {
		payload: { instanceId: Schema.String },
		success: LiveMap.Change(InstanceWorld, Schema.String),
		error: Schema.Union([...access, NotForThisKind]),
		stream: true,
	}),
	Rpc.make('SetWorldDisplayStatus', {
		payload: {
			instanceId: Schema.String,
			worldType: WorldType,
			/** A singleplayer world's folder or a server's address. */
			worldId: Schema.String,
			displayStatus: DisplayStatus,
		},
		error: Schema.Union([...access, NotForThisKind]),
	}),
	/** `null` until the instance is installed. */
	Rpc.make('GetInstanceProtocolVersion', {
		payload: { instanceId: Schema.String },
		success: Schema.NullOr(ProtocolVersion),
		error: Schema.Union([...access, NotForThisKind, VersionDataUnavailable]),
	}),
	Rpc.make('GetSingleplayerWorld', {
		payload: World,
		success: SingleplayerWorld,
		error: Schema.Union([...access, NotForThisKind, InvalidWorldName, WorldNotFound, InvalidWorld]),
	}),
	Rpc.make('DeleteWorld', {
		payload: World,
		error: Schema.Union([...access, NotForThisKind, InvalidWorldName, WorldNotFound, WorldInUse]),
	}),
	Rpc.make('RenameWorld', {
		payload: { ...World, name: Schema.String },
		error: Schema.Union([
			...access,
			NotForThisKind,
			InvalidWorldName,
			WorldNotFound,
			WorldInUse,
			InvalidWorld,
		]),
	}),
	Rpc.make('ResetWorldIcon', {
		payload: World,
		error: Schema.Union([...access, NotForThisKind, InvalidWorldName, WorldNotFound]),
	}),
	/** Zips the world into the instance's `backups` folder, and answers the archive's size. */
	Rpc.make('BackupWorld', {
		payload: World,
		success: Num.u64,
		error: Schema.Union([...access, NotForThisKind, InvalidWorldName, WorldNotFound, WorldInUse]),
	}),
	/** Answers the new server's index. */
	Rpc.make('AddInstanceServer', {
		payload: {
			instanceId: Schema.String,
			name: Schema.String,
			address: Schema.String,
			packStatus: ServerPackStatus,
			projectId: Schema.NullOr(Schema.String),
			contentKind: Schema.NullOr(Schema.String),
		},
		success: Num.u32,
		error: Schema.Union([...access, NotForThisKind, InvalidServerList]),
	}),
	Rpc.make('EnsureManagedInstanceServer', {
		payload: { instanceId: Schema.String, name: Schema.String, address: Schema.String },
		error: Schema.Union([...access, NotForThisKind, InvalidServerList]),
	}),
	/** Needs the engine's owner: desyncing can drop the server from every instance that has it. */
	Rpc.make('DesyncInstanceServer', {
		payload: { instanceId: Schema.String, serverId: Schema.String, mode: DesyncServerMode },
		error: Schema.Union([...access, NotForThisKind, InstanceNotSyncing, SyncedServerNotFound]),
	}),
	Rpc.make('EditInstanceServer', {
		payload: {
			...Server,
			name: Schema.String,
			address: Schema.String,
			packStatus: ServerPackStatus,
		},
		error: Schema.Union([...access, NotForThisKind, InvalidServerList, ServerNotFound]),
	}),
	Rpc.make('RemoveInstanceServer', {
		payload: Server,
		error: Schema.Union([...access, NotForThisKind, InvalidServerList, ServerNotFound]),
	}),
)
