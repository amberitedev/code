/** The desktop host's own RPCs, beside the engine's: what only the App's Rust answers. */
import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

/** How the App's start is going. The engine starts once the window is up. */
export const Startup = Schema.TaggedUnion({
	Starting: {},
	Ready: {},
	/** The engine could not start, such as when its data folder cannot be opened. */
	Failed: { reason: Schema.String },
})
export type Startup = typeof Startup.Type

export const DesktopRpcs = RpcGroup.make(
	/** The startup now, then each change. */
	Rpc.make('WatchStartup', { success: Startup, stream: true }),
	/** Starts the engine again after it failed. Does nothing while starting or once ready. */
	Rpc.make('RetryStartup', {}),
)
