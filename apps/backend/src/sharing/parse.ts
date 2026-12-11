import {
	MAX_VERSION_FILES,
	REMOVED_FILE_FOLDERS,
	REMOVED_FILE_SUFFIXES,
} from '@amberite/contracts/schema/protocol'
import type {
	ExternalFile,
	NewInstanceVersion,
	RemovedFile,
} from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { invalid, refuse } from '../common/failure'

// The rules of a pushed version that its contract schema cannot state, checked as far as they
// can be without hashing.

/** Files encrypted with a key derived from their own content, so one copy serves every share. */
const CONTENT_TYPES = new Set(['mod', 'resourcepack', 'shader', 'datapack'])

/**
 * A shared file's name is its path inside the instance, such as `config/foo.toml`, or a bare file
 * name for content files. Slashes separate; nothing may escape the instance folder.
 */
const safePath = (name: string) =>
	!/[\\\u0000-\u001f]/.test(name) &&
	name.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

/** Windows device names, as `is_reserved_windows_device_name` in `packages/path-util`. */
const RESERVED_DEVICE_NAMES = [
	...['CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$'],
	...['COM', 'LPT'].flatMap((name) => [...'123456789¹²³'].map((digit) => name + digit)),
]

/**
 * Whether `name` is one plain file name, as `path_util::is_safe_file_name` decides: no
 * separator of either kind, no drive prefix, not `.` or `..`, and no Windows device name
 * (`CON`, `con.jar`, `NUL:x`).
 */
function safeFileName(name: string): boolean {
	if (!name || name === '.' || name === '..' || /[/\\]/.test(name) || /^[a-z]:/i.test(name))
		return false
	const upper = name.replace(/[a-z]/g, (letter) => letter.toUpperCase())
	return !RESERVED_DEVICE_NAMES.some(
		(device) => upper.startsWith(device) && /^($|[.:])/.test(upper.slice(device.length)),
	)
}

/** A `removed_files` entry by the App's own rules (`SharedInstanceRemovedFile::validate` in app-lib). */
const removable = (file: RemovedFile) =>
	file.type === 'version' ||
	(REMOVED_FILE_FOLDERS.includes(file.parent) &&
		!/[\u0000-\u001f]/.test(file.filename) &&
		safeFileName(file.filename) &&
		REMOVED_FILE_SUFFIXES.some((suffix) => file.filename.endsWith(suffix)))

/** A push's body, with its Modrinth ids deduplicated and its files' `url` cleared. */
export const checkNewVersion = (body: NewInstanceVersion) =>
	Effect.gen(function* () {
		if (body.external_files.length > MAX_VERSION_FILES)
			return yield* refuse(
				'too_many_files',
				`A shared instance can hold at most ${MAX_VERSION_FILES} files`,
			)
		const seen = new Set<string>()
		const external_files: ExternalFile[] = []
		for (const file of body.external_files) {
			if (!safePath(file.file_name)) return yield* invalid('Invalid file path')
			const name = `${file.file_type}:${file.file_name}`
			if (seen.has(name)) return yield* invalid('Duplicate external file')
			seen.add(name)
			// Every chunk of 1 MiB, and the last one even when empty, carries a 16-byte tag.
			const tags = Math.max(1, Math.ceil(file.file_size / 1_048_576))
			if (file.object_size !== file.file_size + 16 * tags)
				return yield* invalid(`Invalid object_size for ${file.file_name}`)
			const content = CONTENT_TYPES.has(file.file_type)
			if (content && file.key !== undefined)
				return yield* invalid(`${file.file_name} must not carry a key`)
			if (!content && file.key === undefined)
				return yield* invalid(`Invalid key for ${file.file_name}`)
			external_files.push({ ...file, url: null })
		}
		if (body.removed_files.length && !body.modpack_id)
			return yield* invalid('Removed modpack files require a modpack_id')
		if (!body.removed_files.every(removable)) return yield* invalid('Invalid removed modpack file')
		return {
			...body,
			external_files,
			modrinth_ids: [...new Set(body.modrinth_ids)],
		} satisfies NewInstanceVersion
	})
