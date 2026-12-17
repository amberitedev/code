// What a share may carry. The backend, `packages/shared` and Rust read the same values.

/** The folder a server's shared files live in. */
export const SERVER_SHARE_FOLDER = 'config'

/** Extensions of the config files a server's share may carry. */
export const SHAREABLE_CONFIG_EXTENSIONS: readonly string[] = [
	'json',
	'json5',
	'jsonc',
	'yml',
	'yaml',
	'css',
	'toml',
	'txt',
	'ini',
	'cfg',
	'conf',
	'properties',
	'xml',
	'nbt',
]

/** The folders a modpack file members do not get may be named in, by path. */
export const REMOVED_FILE_FOLDERS: readonly string[] = [
	'mods',
	'plugins',
	'datapacks',
	'shaderpacks',
	'resourcepacks',
]

/**
 * The endings of a modpack file members do not get, named by path: an addon archive, on or
 * turned off.
 */
export const REMOVED_FILE_SUFFIXES: readonly string[] = [
	'.jar',
	'.zip',
	'.jar.disabled',
	'.zip.disabled',
]
