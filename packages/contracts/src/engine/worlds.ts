/** An instance's singleplayer worlds and its server list, and pinging a server. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError, hostPath, Num } from './shared'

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

const World = {
	instanceId: Schema.String,
	/** The world's folder in `saves`. */
	world: Schema.String,
}
const Server = { instanceId: Schema.String, index: Num.u32 }

export const WorldRpcs = RpcGroup.make(
	Rpc.make('GetServerStatus', {
		payload: { address: Schema.String, protocolVersion: Schema.NullOr(ProtocolVersion) },
		success: ServerStatus,
		error: EngineError,
	}),
	Rpc.make('SetWorldDisplayStatus', {
		payload: {
			instanceId: Schema.String,
			worldType: WorldType,
			/** A singleplayer world's folder or a server's address. */
			worldId: Schema.String,
			displayStatus: DisplayStatus,
		},
		error: EngineError,
	}),
	/** `null` until the instance is installed. */
	Rpc.make('GetInstanceProtocolVersion', {
		payload: { instanceId: Schema.String },
		success: Schema.NullOr(ProtocolVersion),
		error: EngineError,
	}),
	Rpc.make('GetSingleplayerWorld', {
		payload: World,
		success: SingleplayerWorld,
		error: EngineError,
	}),
	Rpc.make('DeleteWorld', { payload: World, error: EngineError }),
	Rpc.make('RenameWorld', { payload: { ...World, name: Schema.String }, error: EngineError }),
	Rpc.make('ResetWorldIcon', { payload: World, error: EngineError }),
	/** Zips the world into the instance's `backups` folder, and answers the archive's size. */
	Rpc.make('BackupWorld', { payload: World, success: Num.u64, error: EngineError }),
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
		error: EngineError,
	}),
	Rpc.make('EnsureManagedInstanceServer', {
		payload: { instanceId: Schema.String, name: Schema.String, address: Schema.String },
		error: EngineError,
	}),
	/** Needs the engine's owner: desyncing can drop the server from every instance that has it. */
	Rpc.make('DesyncInstanceServer', {
		payload: { instanceId: Schema.String, serverId: Schema.String, mode: DesyncServerMode },
		error: EngineError,
	}),
	Rpc.make('EditInstanceServer', {
		payload: {
			...Server,
			name: Schema.String,
			address: Schema.String,
			packStatus: ServerPackStatus,
		},
		error: EngineError,
	}),
	Rpc.make('RemoveInstanceServer', { payload: Server, error: EngineError }),
)
