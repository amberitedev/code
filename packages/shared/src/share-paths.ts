import {
	SERVER_SHARE_FOLDER,
	SHAREABLE_CONFIG_EXTENSIONS,
} from '@amberite/contracts/schema/protocol'

// Twin of `share_paths.rs`; both run `cases/server-share-carries.json`.

/** A relative path with `/` separators that stays inside its folder, as Rust's `is_safe_relative`. */
const isSafeRelative = (path: string) =>
	!/[\\:]/.test(path) && path.split('/').every((part) => part !== '' && !/[. ]$/.test(part))

/**
 * Whether a server's share may carry the file at `path`, relative to the server's folder: a file
 * under `config/`, outside hidden folders, with a config file's extension.
 */
export const serverShareCarries = (path: string) => {
	const [root, ...names] = path.split('/')
	const name = names.at(-1) ?? ''
	const dot = name.lastIndexOf('.')
	return (
		isSafeRelative(path) &&
		root === SERVER_SHARE_FOLDER &&
		names.every((part) => !part.startsWith('.')) &&
		dot >= 0 &&
		SHAREABLE_CONFIG_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase())
	)
}
