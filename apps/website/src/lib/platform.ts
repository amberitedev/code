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

/** The file to hand this visitor: the first listed for their system, their architecture first. */
export function pickFile<File extends Pick<ReleaseFile, 'os' | 'arch'>>(
	files: File[],
	os: Os,
	arch: Arch,
): File | undefined {
	const forOs = files.filter((file) => file.os === os)
	return forOs.find((file) => file.arch === arch) ?? forOs[0]
}
