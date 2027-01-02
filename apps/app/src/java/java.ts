import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { JavaVersion } from '@amberite/contracts/engine'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { readAgain } from '../unread.ts'

/** The major versions Settings picks a Java for, newest first. */
export const JAVA_MAJOR_VERSIONS = [25, 21, 17, 8] as const

export type JavaStatus = 'empty' | 'valid' | 'invalid' | 'checking'

/**
 * Whether the selected path is a usable Java: `checked` is the Java found there, `null` when there
 * is none, and `undefined` while it is checked. A `version` asks for that major version.
 */
export const javaStatus = (
	path: string,
	checked: JavaVersion | null | undefined,
	version: number | null,
): JavaStatus =>
	path === ''
		? 'empty'
		: checked === undefined
			? 'checking'
			: checked !== null && (version === null || checked.parsedVersion === version)
				? 'valid'
				: 'invalid'

/** Minecraft launches `javaw.exe` on Windows, so no console window opens beside it. */
export const windowless = (path: string) => path.replace('java.exe', 'javaw.exe')

/** Why a Java action did not happen, as the user reads it. */
class JavaFailed extends Schema.TaggedError<JavaFailed>()('JavaFailed', {
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

const failed = (error: { readonly message: string }) => new JavaFailed({ reason: error.message })

/** The Java at a path, read again by the host; one it cannot run still counts as chosen. */
const javaAtPath = (path: string, version: number | null) =>
	Effect.flatMap(Desktop, (desktop) =>
		desktop.GetJavaAt({ path: windowless(path) }).pipe(
			Effect.catchTags({
				NotJava: () =>
					Effect.succeed({
						path: windowless(path),
						version: version?.toString() ?? '',
						parsedVersion: version ?? 0,
						architecture: 'x86',
					}),
			}),
			Effect.mapError(failed),
		),
	)

/** The Java at a path, or `null` when it is no Java that runs. */
export class JavaAt extends Query.Service<JavaAt>()('java/JavaAt', {
	args: { path: Schema.String },
	success: Schema.NullOr(JavaVersion),
	error: JavaFailed,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ path }) =>
					desktop
						.GetJavaAt({ path })
						.pipe(
							Effect.catchTags({ NotJava: () => Effect.succeed(null) }),
							Effect.mapError(failed),
						),
		),
	)
}

/** The Java chosen for each major version. */
export class JavaVersions extends Query.Service<JavaVersions>()('java/JavaVersions', {
	success: Schema.Array(JavaVersion),
	error: JavaFailed,
	staleTime: 0,
	refetchInterval: readAgain,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => () => engine.GetJavaVersions().pipe(Effect.mapError(failed))),
	)
}

/** This computer's memory in KiB, which caps what an instance can be given. */
export class SystemMemory extends Query.Service<SystemMemory>()('java/SystemMemory', {
	success: Schema.Number,
	error: JavaFailed,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => () => engine.GetSystemMemory().pipe(Effect.mapError(failed))),
	)
}

/** Reads this computer's memory again. */
export class RefreshSystemMemory extends Command.Service<RefreshSystemMemory>()(
	'java/RefreshSystemMemory',
	{ invalidates: () => [SystemMemory.entry({})] },
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** The Java installs on this computer, of one major version when it is given. */
export class FoundJavaInstalls extends Query.Service<FoundJavaInstalls>()(
	'java/FoundJavaInstalls',
	{
		args: { version: Schema.NullOr(Schema.Number) },
		success: Schema.Array(JavaVersion),
		error: JavaFailed,
		staleTime: 0,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ version }) =>
					engine
						.FindJavaInstalls(version === null ? {} : { version })
						.pipe(Effect.mapError(failed)),
		),
	)
}

/** Looks for the Java installs again. */
export class RefreshJavaInstalls extends Command.Service<RefreshJavaInstalls>()(
	'java/RefreshJavaInstalls',
	{
		args: { version: Schema.NullOr(Schema.Number) },
		invalidates: (args) => [FoundJavaInstalls.entry(args)],
	},
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** Chooses the Java for its major version. */
export class SetJavaVersion extends Command.Service<SetJavaVersion>()('java/SetJavaVersion', {
	args: { java: JavaVersion },
	error: JavaFailed,
	invalidates: () => [JavaVersions.entry({})],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ java }) =>
					engine.SetJavaVersion({ java }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Downloads the Java of this major version, and answers it. */
export class InstallJava extends Command.Service<InstallJava>()('java/InstallJava', {
	args: { version: Schema.Number },
	success: JavaVersion,
	error: JavaFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const desktop = yield* Desktop
			return ({ version }) =>
				engine.InstallJava({ version }).pipe(
					Effect.mapError(failed),
					Effect.flatMap((path) => javaAtPath(path, version)),
					Effect.provideService(Desktop, desktop),
				)
		}),
	)
}

/** The Java at a path the user typed or picked. */
export class ReadJava extends Command.Service<ReadJava>()('java/ReadJava', {
	args: { path: Schema.String, version: Schema.NullOr(Schema.Number) },
	success: JavaVersion,
	error: JavaFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ path, version }) =>
					javaAtPath(path, version).pipe(Effect.provideService(Desktop, desktop)),
		),
	)
}

/** A Java binary the user picks, or `null` when they pick none. */
export class BrowseJava extends Command.Service<BrowseJava>()('java/BrowseJava', {
	success: Schema.NullOr(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) => () => dialog.openFile().pipe(Effect.map((path) => path ?? null)),
		),
	)
}

/** Copies a path to the clipboard. */
export class CopyJavaPath extends Command.Service<CopyJavaPath>()('java/CopyJavaPath', {
	args: { path: Schema.String },
	error: JavaFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ path }) =>
			Effect.tryPromise({
				try: () => navigator.clipboard.writeText(path),
				catch: (cause) =>
					new JavaFailed({ reason: cause instanceof Error ? cause.message : String(cause) }),
			}),
		),
	)
}

/** The Java major version an instance's game version and loader run on. */
export class RecommendedJava extends Query.Service<RecommendedJava>()('java/RecommendedJava', {
	args: { instanceId: Schema.String },
	success: Schema.Number,
	error: JavaFailed,
	staleTime: '1 hour',
	refetchInterval: readAgain,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.GetRecommendedJavaVersion({ id: instanceId }).pipe(Effect.mapError(failed)),
		),
	)
}
