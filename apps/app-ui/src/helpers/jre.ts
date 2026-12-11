import { desktop } from '@amberite/contracts/app'
import { java, type JavaVersion } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'

export type { JavaVersion }

export const getJavaVersions = Local.use((local) => local.call(java.GetJavaVersions))

/** Runs the Java at `path`; fails if it is not a valid Java install. */
export const getJre = (path: string) =>
	Local.use((local) => local.call(desktop.getJavaAt, { query: { path } }))

// A path typed into an empty slot comes without its version, so it is saved once it names a Java.
// An empty path saves nothing: a slot cannot be cleared.
export const setJavaVersion = (javaVersion: Partial<JavaVersion>) =>
	Effect.gen(function* () {
		const { path, parsed_version, version, architecture } = javaVersion
		if (!path) return
		const body =
			parsed_version === undefined || version === undefined || architecture === undefined
				? yield* Effect.orElseSucceed(getJre(path), () => null)
				: { parsed_version, version, architecture, path }
		if (!body) return
		yield* Local.use((local) => local.call(java.SetJavaVersion, { body }))
	})

export const findFilteredJres = (version: number | null) =>
	Local.use((local) =>
		local.call(java.FindJavaInstalls, { query: version === null ? {} : { version } }),
	)

/** Installs the given Java major version and succeeds with the path of its binary. */
export const autoInstallJava = (javaVersion: number) =>
	Local.use((local) => local.call(java.InstallJava, { body: javaVersion }))

/** Total system memory in KiB. */
export const getMaxMemory = Local.use((local) => local.call(java.GetSystemMemory))
