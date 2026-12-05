import { desktop } from '@amberite/contracts/app'
import { java, type JavaVersion } from '@amberite/contracts/engine'

import { apiClient } from '@/platform/modrinth-client'

export type { JavaVersion }

export async function getJavaVersions() {
	return await apiClient.local.call(java.GetJavaVersions)
}

// A path typed into an empty slot comes without its version, so it is saved once it names a Java.
// An empty path saves nothing: a slot cannot be cleared.
export async function setJavaVersion(javaVersion: Partial<JavaVersion>) {
	if (!javaVersion.path) return
	const body =
		javaVersion.parsed_version === undefined
			? await getJre(javaVersion.path).catch(() => null)
			: (javaVersion as JavaVersion)
	if (!body) return
	return await apiClient.local.call(java.SetJavaVersion, { body })
}

export async function findFilteredJres(version: number | null) {
	return await apiClient.local.call(java.FindJavaInstalls, {
		query: { version: version ?? undefined },
	})
}

/** Runs the Java at `path`; rejects if it is not a valid Java install. */
export async function getJre(path: string) {
	return await apiClient.local.call(desktop.getJavaAt, { query: { path } })
}

/** Installs the given Java major version and resolves to the path of its binary. */
export async function autoInstallJava(javaVersion: number) {
	return await apiClient.local.call(java.InstallJava, { body: javaVersion })
}

/** Total system memory in KiB. */
export async function getMaxMemory() {
	return await apiClient.local.call(java.GetSystemMemory)
}
