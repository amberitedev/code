import * as Schema from 'effect/Schema'

export const Os = Schema.Literals(['windows', 'linux', 'macos'])
export type Os = typeof Os.Type

export const Arch = Schema.Literals(['x64', 'arm64'])
export type Arch = typeof Arch.Type

export interface ReleaseFile {
	readonly os: Os
	readonly arch: Arch
	/** What the file is, as a visitor would call it: "Installer", "AppImage". */
	readonly kind: string
	readonly name: string
	readonly url: string
	readonly bytes: number
}

export interface Release {
	readonly version: string
	readonly files: ReadonlyArray<ReleaseFile>
}

export interface Releases {
	readonly app: Release | null
	readonly core: Release | null
}

export const REPOSITORY_URL = 'https://github.com/amberitedev/code'

/** The newest stable App and Core. A page links straight to their files, so a download costs us nothing. */
export const releases = __RELEASES__

export const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`

export const osNames = { windows: 'Windows', linux: 'Linux', macos: 'macOS' } satisfies Record<
	Os,
	string
>
