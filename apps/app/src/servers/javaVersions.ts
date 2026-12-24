/** The Java versions a Core can install. */
export const JAVA_VERSIONS = [8, 11, 17, 21, 25] as const

/**
 * The Java versions a Minecraft release runs well on, as Modrinth Hosting offers them; every one
 * for a snapshot or a server with nothing installed.
 */
export const compatibleJava = (gameVersion: string | null): ReadonlyArray<number> => {
	const release = /^(\d+)\.(\d+)/.exec(gameVersion ?? '')
	if (release === null) return JAVA_VERSIONS
	const major = Number(release[1])
	const minor = Number(release[2])
	if (major > 1) return major >= 26 ? [25] : JAVA_VERSIONS
	if (minor >= 20) return [21]
	if (minor >= 17) return [17, 21]
	if (minor >= 12) return [8, 11, 17, 21]
	if (minor >= 6) return [8, 11]
	return [8]
}
