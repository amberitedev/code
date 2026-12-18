/** What the engine is doing, live: loading bars and warnings. Lists stream their own changes. */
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
	SharedInstancePublish: { instanceId: Schema.String, instanceName: Schema.String },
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

export const Warning = Schema.Struct({ message: Schema.String })
export type Warning = typeof Warning.Type

export const EventRpcs = RpcGroup.make(
	/** The loading bars now, then again after every change. */
	Rpc.make('WatchLoadingBars', {
		success: Schema.Array(LoadingBar),
		error: EngineError,
		stream: true,
	}),
	/** Each warning the engine raises for a person to see. */
	Rpc.make('WatchWarnings', { success: Warning, error: EngineError, stream: true }),
)
