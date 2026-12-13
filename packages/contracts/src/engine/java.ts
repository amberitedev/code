/** Java installs and the system's memory. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError, hostPath, Num } from './shared'

export const JavaVersion = Schema.Struct({
	/** The major version, such as 21. */
	parsedVersion: Num.u32,
	version: Schema.String,
	architecture: Schema.String,
	/** The path of its `java` binary. */
	path: hostPath(),
})
export type JavaVersion = typeof JavaVersion.Type

export const JavaRpcs = RpcGroup.make(
	/** The Java chosen for each major version. */
	Rpc.make('GetJavaVersions', { success: Schema.Array(JavaVersion), error: EngineError }),
	/** Chooses the Java for its major version. */
	Rpc.make('SetJavaVersion', { payload: { java: JavaVersion }, error: EngineError }),
	/** The Java installs found on this machine, of one major version when it is given. */
	Rpc.make('FindJavaInstalls', {
		payload: { version: Schema.optionalKey(Num.u32) },
		success: Schema.Array(JavaVersion),
		error: EngineError,
	}),
	/** Downloads the Java of this major version, and answers the path of its binary. */
	Rpc.make('InstallJava', {
		payload: { version: Num.u32 },
		success: Schema.String,
		error: EngineError,
	}),
	/** This machine's memory, in KiB. */
	Rpc.make('GetSystemMemory', { success: Num.u64, error: EngineError }),
)
