import { desktop } from '@amberite/contracts/app'
import { java, type JavaVersion } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

/** Every query under the old `['system', ...]` key. */
export const SystemTag = Query.Tag('system')

/** The Java chosen for each major version. */
export class JavaVersions extends Query.Service<JavaVersions>()('system/JavaVersions', {
	success: wire<{ readonly [major: number]: JavaVersion }>(),
	error: ApiCallError,
	staleTime: 0,
	tags: [SystemTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => retryQuery()(local.call(java.GetJavaVersions))),
	)
}

/** The Java at `path`, or null when it is not a Java install. */
export class Jre extends Query.Service<Jre>()('system/Jre', {
	args: { path: Schema.String },
	success: wire<JavaVersion | null>(),
	staleTime: 'Infinity',
	tags: [SystemTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ path }) =>
					local
						.call(desktop.getJavaAt, { query: { path } })
						.pipe(Effect.orElseSucceed((): JavaVersion | null => null)),
		),
	)
}

/** The Java installs found on this computer, of `version` when it is given. */
export class DetectedJres extends Query.Service<DetectedJres>()('system/DetectedJres', {
	args: { version: Schema.NullOr(Schema.Number) },
	success: wire<ReadonlyArray<JavaVersion>>(),
	error: ApiCallError,
	staleTime: 0,
	tags: [SystemTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ version }) =>
					retryQuery()(
						local.call(java.FindJavaInstalls, { query: version === null ? {} : { version } }),
					),
		),
	)
}

/** Total system memory in KiB. */
export class MaxMemory extends Query.Service<MaxMemory>()('system/MaxMemory', {
	success: Schema.Number,
	error: ApiCallError,
	staleTime: 'Infinity',
	idleTimeToLive: 'Infinity',
	tags: [SystemTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => retryQuery()(local.call(java.GetSystemMemory))),
	)
}
