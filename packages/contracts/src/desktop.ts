/** The desktop host's own RPCs, beside the engine's: what only the App's Rust answers. */
import { LiveMap } from '@rsfx/effect'
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { hostPath, Num } from './engine/shared'
import { AppSettingsRpcs } from './settings'

/** Why the engine could not start. The UI words each one; only an unknown cause carries a message. */
export const StartupFailure = Schema.TaggedUnion({
	/** The data folder was being moved, and its new disk has no room for it. */
	DirectoryMoveNoSpace: {},
	/** The data folder was being moved somewhere the App may not write. */
	DirectoryMovePermissionDenied: {},
	DirectoryMoveFailed: {},
	Unknown: { detail: Schema.String },
})
export type StartupFailure = typeof StartupFailure.Type

/** How the App's start is going. The engine starts once the window is up. */
export const Startup = Schema.TaggedUnion({
	Starting: {},
	Ready: {},
	Failed: { reason: StartupFailure },
})
export type Startup = typeof Startup.Type

/** A screenshot in an instance's `screenshots` folder. */
export const Screenshot = Schema.Struct({
	id: Schema.String,
	/** The instance whose folder holds it. Instances that sync screenshots share one folder. */
	instanceId: Schema.String,
	instanceName: Schema.String,
	fileName: Schema.String,
	createdAt: Schema.DateTimeUtc,
	/** Milliseconds since the epoch. */
	modifiedAt: Num.i64,
	groupId: Schema.NullOr(Schema.String),
	path: hostPath(),
})
export type Screenshot = typeof Screenshot.Type

export const DesktopRpcs = RpcGroup.make(
	/** The startup now, then each change. */
	Rpc.make('WatchStartup', { success: Startup, stream: true }),
	/** Starts the engine again after it failed. Does nothing while starting or once ready. */
	Rpc.make('RetryStartup', {}),
	/** Every instance's screenshots, live: every row, then each change. */
	Rpc.make('WatchScreenshots', {
		success: LiveMap.Change(Screenshot, Schema.String),
		stream: true,
	}),
).merge(AppSettingsRpcs)
