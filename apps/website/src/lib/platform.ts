import type { Arch, Os, ReleaseFile } from './releases'

interface UserAgentData {
	getHighEntropyValues(hints: string[]): Promise<{ architecture?: string }>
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

/** Browsers say x64 unless asked; only Chromium answers, so everything else counts as x64. */
export async function detectArch(): Promise<Arch> {
	const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData
	const hints = await data?.getHighEntropyValues(['architecture']).catch(() => null)
	return hints?.architecture === 'arm' ? 'arm64' : 'x64'
}

/** What a download button knows about one file: `DownloadButton.astro` writes these as JSON. */
export type DownloadChoice = Pick<ReleaseFile, 'os' | 'arch' | 'url'> & {
	label: string
	note: string
}

/**
 * The file to hand this visitor: the first listed for their system and architecture. Windows on ARM
 * runs x64 programs, so it takes one of those when there is nothing else.
 */
export function pickFile(files: DownloadChoice[], os: Os, arch: Arch): DownloadChoice | undefined {
	const forOs = files.filter((file) => file.os === os)
	return forOs.find((file) => file.arch === arch) ?? (os === 'windows' ? forOs[0] : undefined)
}
