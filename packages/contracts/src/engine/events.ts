/** What the engine is doing, live: loading bars, instance changes, game processes and warnings. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError, Num } from './shared'

export const LoadingBarKind = Schema.TaggedUnion({
	LegacyDataMigration: {},
	DirectoryMove: { from: Schema.String, to: Schema.String },
	JavaDownload: { version: Num.u32 },
	PackFileDownload: {
		instanceId: Schema.String,
		packName: Schema.String,
		icon: Schema.NullOr(Schema.String),
		packVersion: Schema.String,
	},
	PackDownload: {
		instanceId: Schema.String,
		packName: Schema.String,
		icon: Schema.NullOr(Schema.String),
		packId: Schema.NullOr(Schema.String),
		packVersion: Schema.NullOr(Schema.String),
	},
	PackImport: { packName: Schema.String },
	MinecraftDownload: { instanceId: Schema.String, instanceName: Schema.String },
	ZipExtract: { instanceId: Schema.String, instanceName: Schema.String },
	PackExport: { instanceId: Schema.String, instanceName: Schema.String },
	ConfigChange: { newPath: Schema.String },
	CopyInstance: { importLocation: Schema.String, instanceName: Schema.String },
	LauncherUpdate: { version: Schema.String, currentVersion: Schema.String },
})
export type LoadingBarKind = typeof LoadingBarKind.Type

export const LoadingBar = Schema.Struct({
	id: Schema.String,
	message: Schema.String,
	total: Schema.Number,
	current: Schema.Number,
	kind: LoadingBarKind,
})
export type LoadingBar = typeof LoadingBar.Type

/** Something happened to an instance. */
export const InstanceEvent = Schema.TaggedUnion({
	Created: { instanceId: Schema.String },
	Edited: { instanceId: Schema.String },
	Removed: { instanceId: Schema.String },
	/** Its content files were indexed again. */
	Synced: { instanceId: Schema.String },
	ServersUpdated: { instanceId: Schema.String },
	ScreenshotsUpdated: { instanceId: Schema.String },
	WorldUpdated: { instanceId: Schema.String, world: Schema.String },
	ServerJoined: {
		instanceId: Schema.String,
		host: Schema.String,
		port: Num.u16,
		timestamp: Schema.String,
	},
	ContentInstallFinished: { instanceId: Schema.String, projectIds: Schema.Array(Schema.String) },
	ContentInstallFailed: {
		instanceId: Schema.String,
		projectIds: Schema.Array(Schema.String),
		message: Schema.String,
	},
	/** Files in its folder changed on disk: whoever lists them reads them again. */
	FilesChanged: { instanceId: Schema.String },
})
export type InstanceEvent = typeof InstanceEvent.Type

/** A game started or stopped. */
export const ProcessEvent = Schema.TaggedUnion({
	Launched: { instanceId: Schema.String, processId: Schema.String, message: Schema.String },
	Finished: {
		instanceId: Schema.String,
		processId: Schema.String,
		/** The game exited with a failure without being stopped. */
		crashed: Schema.Boolean,
		message: Schema.String,
	},
})
export type ProcessEvent = typeof ProcessEvent.Type

export const Warning = Schema.Struct({ message: Schema.String })
export type Warning = typeof Warning.Type

export const EventRpcs = RpcGroup.make(
	/** The loading bars now, then again after every change. */
	Rpc.make('WatchLoadingBars', {
		success: Schema.Array(LoadingBar),
		error: EngineError,
		stream: true,
	}),
	/** Each change to an instance the caller may view, from when the call starts. */
	Rpc.make('WatchInstanceEvents', { success: InstanceEvent, error: EngineError, stream: true }),
	/** Each game that starts or stops, of the instances the caller may view. */
	Rpc.make('WatchProcessEvents', { success: ProcessEvent, error: EngineError, stream: true }),
	/** Each warning the engine raises for a person to see. */
	Rpc.make('WatchWarnings', { success: Warning, error: EngineError, stream: true }),
)
