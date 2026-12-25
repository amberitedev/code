/**
 * The App's own calls for playing on this computer: launching an instance, and how the library
 * shows the instances. A Core never answers them, so they join `DesktopRpcs`.
 */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { MinecraftSignInFailed } from './accounts'
import { ImportLauncherType } from './engine/installs'
import { hostPath, InstanceNotFound, Num } from './engine/shared'
import { InstanceWorld } from './engine/worlds'

/** Where the game goes once it has started. */
export const QuickPlay = Schema.TaggedUnion({
	/** The title screen. */
	None: {},
	Server: { address: Schema.String },
	/** A singleplayer world, by its folder in `saves`. */
	World: { world: Schema.String },
})
export type QuickPlay = typeof QuickPlay.Type

/** No Minecraft account is signed in to play as. */
export class MinecraftAccountRequired extends Schema.TaggedError<MinecraftAccountRequired>()(
	'MinecraftAccountRequired',
	{},
) {
	override get message(): string {
		return 'Sign in to a Minecraft account to play.'
	}
}

/** The instance is locked: Modrinth found something unsafe in it. */
export class InstanceLocked extends Schema.TaggedError<InstanceLocked>()('InstanceLocked', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'This instance has been locked.'
	}
}

/** An install of the instance failed and waits to be resumed or cancelled. */
export class InstallPaused extends Schema.TaggedError<InstallPaused>()('InstallPaused', {
	instanceId: Schema.String,
}) {
	override get message(): string {
		return 'Finish or cancel the install of this instance before playing it.'
	}
}

/** No version of the instance's loader is chosen or found. Repairing the instance finds one. */
export class NoLoaderVersion extends Schema.TaggedError<NoLoaderVersion>()('NoLoaderVersion', {
	instanceId: Schema.String,
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

/** The game could not start, such as when its Java is missing. `reason` says why, for the user. */
export class LaunchFailed extends Schema.TaggedError<LaunchFailed>()('LaunchFailed', {
	instanceId: Schema.String,
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

/** A library group of instances. Favorites is one, with the id `group:favorites`. */
export const InstanceGroup = Schema.Struct({ id: Schema.String, name: Schema.String })
export type InstanceGroup = typeof InstanceGroup.Type

export const FAVORITES_GROUP_ID = 'group:favorites'

export const InstanceGroups = Schema.Struct({
	/** In the library's order. */
	groups: Schema.Array(InstanceGroup),
	/** Each instance's group ids, by instance id. An instance in no group is absent. */
	memberships: Schema.Record(Schema.String, Schema.Array(Schema.String)),
})
export type InstanceGroups = typeof InstanceGroups.Type

/** A group name that is empty, too long or reserved. `reason` says which, for the user. */
export class InvalidGroupName extends Schema.TaggedError<InvalidGroupName>()('InvalidGroupName', {
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

/** The launcher's folder could not be read. `reason` says why, for the user. */
export class LauncherFolderUnreadable extends Schema.TaggedError<LauncherFolderUnreadable>()(
	'LauncherFolderUnreadable',
	{ reason: Schema.String },
) {
	override get message(): string {
		return this.reason
	}
}

/** A file the App was asked to write could not be written. `reason` is for the user. */
export class FileNotWritten extends Schema.TaggedError<FileNotWritten>()('FileNotWritten', {
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

/** A world or server played lately, with its instance. */
export const RecentWorld = Schema.Struct({ instanceId: Schema.String, world: InstanceWorld })
export type RecentWorld = typeof RecentWorld.Type

export const PlayingRpcs = RpcGroup.make(
	/**
	 * Starts the instance's game as the active Minecraft account, after any repair it needs. It
	 * answers once the game is running; `WatchProcesses` follows it from there.
	 */
	Rpc.make('PlayInstance', {
		payload: { instanceId: Schema.String, quickPlay: QuickPlay },
		error: Schema.Union([
			InstanceNotFound,
			MinecraftAccountRequired,
			InstanceLocked,
			InstallPaused,
			MinecraftSignInFailed,
			NoLoaderVersion,
			LaunchFailed,
		]),
	}),
	/** The ids of the instances the signed-in account hides from the library, now and after each change. */
	Rpc.make('WatchHiddenInstances', { success: Schema.Array(Schema.String), stream: true }),
	/** Hides the instance from the library or shows it again. Signed out, nothing is hidden. */
	Rpc.make('SetInstanceHidden', {
		payload: { instanceId: Schema.String, hidden: Schema.Boolean },
	}),
	/** The instance's folder on this computer. */
	Rpc.make('GetInstancePath', {
		payload: { instanceId: Schema.String },
		success: hostPath(),
		error: InstanceNotFound,
	}),
	/** The library's groups and each instance's, now and after each change. */
	Rpc.make('WatchInstanceGroups', { success: InstanceGroups, stream: true }),
	/** A new group, first in the order after Favorites. */
	Rpc.make('CreateInstanceGroup', {
		payload: { name: Schema.String },
		success: InstanceGroup,
		error: InvalidGroupName,
	}),
	/** Favorites keeps its name. */
	Rpc.make('RenameInstanceGroup', {
		payload: { id: Schema.String, name: Schema.String },
		error: InvalidGroupName,
	}),
	/** Its instances stay, outside it. Favorites cannot be deleted. */
	Rpc.make('DeleteInstanceGroup', { payload: { id: Schema.String } }),
	/** Orders the groups as `ids` lists them, the unlisted ones after. Favorites stays first. */
	Rpc.make('SetInstanceGroupOrder', { payload: { ids: Schema.Array(Schema.String) } }),
	/** Replaces the groups of each instance named. */
	Rpc.make('SetInstanceGroupMemberships', {
		payload: {
			updates: Schema.Array(
				Schema.Struct({ instanceId: Schema.String, groupIds: Schema.Array(Schema.String) }),
			),
		},
	}),
	/** Where the launcher keeps its instances by default, when that folder exists. */
	Rpc.make('GetDefaultLauncherPath', {
		payload: { launcherType: ImportLauncherType },
		success: Schema.NullOr(hostPath()),
	}),
	/** The names of the instance folders under a launcher's folder, which `ImportInstance` takes. */
	Rpc.make('ListImportableInstances', {
		payload: { launcherType: ImportLauncherType, basePath: hostPath() },
		success: Schema.Array(Schema.String),
		error: LauncherFolderUnreadable,
	}),
	/**
	 * The worlds and servers played most recently across every instance, newest first, now and
	 * after each play or change to them. Hidden ones are left out.
	 */
	Rpc.make('WatchRecentWorlds', {
		payload: { limit: Num.u32 },
		success: Schema.Array(RecentWorld),
		stream: true,
	}),
	/** Writes a desktop shortcut called `name` that starts the instance, and answers where it went. */
	Rpc.make('CreateShortcut', {
		payload: {
			instanceId: Schema.String,
			quickPlay: QuickPlay,
			name: Schema.String,
			outputPath: hostPath(),
		},
		success: hostPath(),
		error: FileNotWritten,
	}),
	/** The instance keeps the servers it has, and no longer shares its list with other instances. */
	Rpc.make('StopSyncingServers', {
		payload: { instanceId: Schema.String },
		error: InstanceNotFound,
	}),
	/**
	 * Writes the instance as a Modrinth modpack at `path`, with the files and folders of
	 * `ListPackExportCandidates` that `include` names.
	 */
	Rpc.make('ExportModpack', {
		payload: {
			instanceId: Schema.String,
			path: hostPath(),
			name: Schema.String,
			versionId: Schema.String,
			description: Schema.NullOr(Schema.String),
			include: Schema.Array(Schema.String),
		},
		error: FileNotWritten,
	}),
)
