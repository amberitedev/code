import type { Arch, Os, ReleaseFile } from './releases.ts'

interface UserAgentData {
	getHighEntropyValues(hints: ReadonlyArray<string>): Promise<{ readonly architecture?: string }>
}

/** The visitor's desktop system, or `null` on a phone or anything we cannot name. */
export function detectOs(): Os | null {
	const agent = navigator.userAgent
	if (/Android|iPhone|iPad|iPod/i.test(agent)) return null
	if (/Windows/i.test(agent)) return 'windows'
	if (/Macintosh|Mac OS X/i.test(agent)) return 'macos'
	if (/Linux|X11|CrOS/i.test(agent)) return 'linux'
	return null
}

/** Only Chromium answers when asked. Firefox on Linux names ARM in its user agent, and the rest count as x64. */
export async function detectArch(): Promise<Arch> {
	const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData
	const hints = await data?.getHighEntropyValues(['architecture']).catch(() => null)
	return hints?.architecture === 'arm' || /\b(?:aarch64|arm64)\b/i.test(navigator.userAgent)
		? 'arm64'
		: 'x64'
}

/**
 * The file to hand this visitor: the first listed for their system and architecture. Windows on ARM
 * runs x64 programs, so it takes one of those when there is nothing else.
 */
export function pickFile(
	files: ReadonlyArray<ReleaseFile>,
	{ os, arch }: { readonly os: Os; readonly arch: Arch },
): ReleaseFile | undefined {
	const forOs = files.filter((file) => file.os === os)
	return forOs.find((file) => file.arch === arch) ?? (os === 'windows' ? forOs[0] : undefined)
}
