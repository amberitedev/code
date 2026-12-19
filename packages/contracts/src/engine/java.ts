/** Java installs and the system's memory. */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { Forbidden, hostPath, Num, SessionEnded } from './shared'

export const JavaVersion = Schema.Struct({
	/** The major version, such as 21. */
	parsedVersion: Num.u32,
	version: Schema.String,
	architecture: Schema.String,
	/** The path of its `java` binary. */
	path: hostPath(),
})
export type JavaVersion = typeof JavaVersion.Type

/** Azul publishes no Java of this major version for this computer. */
export class JavaNotAvailable extends Schema.TaggedError<JavaNotAvailable>()('JavaNotAvailable', {
	version: Num.u32,
}) {
	override get message(): string {
		return `Java ${this.version} is not available for this computer.`
	}
}

/** The Java could not be fetched, because the network or Azul failed. */
export class JavaDownloadFailed extends Schema.TaggedError<JavaDownloadFailed>()(
	'JavaDownloadFailed',
	{ version: Num.u32, cause: Schema.Defect() },
) {
	override get message(): string {
		return `Java ${this.version} could not be downloaded.`
	}
}

/** Java belongs to the engine's computer, so only its owner may ask. */
const access = [SessionEnded, Forbidden] as const

/** Each call fails only with its own errors; anything else is a defect. */
export const JavaRpcs = RpcGroup.make(
	/** The Java chosen for each major version. */
	Rpc.make('GetJavaVersions', { success: Schema.Array(JavaVersion), error: Schema.Union(access) }),
	/** Chooses the Java for its major version. */
	Rpc.make('SetJavaVersion', { payload: { java: JavaVersion }, error: Schema.Union(access) }),
	/** The Java installs found on this machine, of one major version when it is given. */
	Rpc.make('FindJavaInstalls', {
		payload: { version: Schema.optionalKey(Num.u32) },
		success: Schema.Array(JavaVersion),
		error: Schema.Union(access),
	}),
	/** Downloads the Java of this major version, and answers the path of its binary. */
	Rpc.make('InstallJava', {
		payload: { version: Num.u32 },
		success: Schema.String,
		error: Schema.Union([...access, JavaNotAvailable, JavaDownloadFailed]),
	}),
	/** This machine's memory, in KiB. */
	Rpc.make('GetSystemMemory', { success: Num.u64, error: Schema.Union(access) }),
)
