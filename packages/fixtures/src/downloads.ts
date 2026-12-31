// Minecraft, Java, loaders and server jars are downloaded once per machine, into a cache in the
// primary checkout's `target/dev-shared`. Each App and Core gets copies, free on ReFS and APFS and
// about 4 GB for an App elsewhere. No hard links: the permissions the sandbox gives a file on
// Windows would be those of every link to it.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'

type Kind = 'app' | 'core'

/** Twice as fast as one at a time, for the thousands of small files of a new App. */
const COPIES_AT_ONCE = 16

/** Per-install state the engine keeps in `meta`, which no other install should see. */
const NOT_SHARED = new Set(['install_job_backups'])

function cache(primary: string, kind: Kind): string {
	return NodePath.join(primary, 'target', 'dev-shared', 'game-files', kind)
}

/**
 * Whether a path in `meta`, with `/` separators, is shared: not a download still being written,
 * not per-install state, and not a version profile the engine merged, which depends on its code.
 */
function shared(path: string): boolean {
	const parts = path.split('/')
	const name = parts.at(-1) ?? ''
	// The engine writes a download under a temporary dot name and renames it when it is whole.
	if (name.startsWith('.')) return false
	if (parts.length === 1 && NOT_SHARED.has(name)) return false
	return !(parts.length === 3 && parts[0] === 'versions' && name === `${parts[1]}.json`)
}

/** How many shared files a folder holds. Listing is far cheaper than asking about each file. */
function count(folder: string, path = ''): number {
	if (!NodeFS.existsSync(folder)) return 0
	let files = 0
	for (const entry of NodeFS.readdirSync(folder, { withFileTypes: true })) {
		const inner = path ? `${path}/${entry.name}` : entry.name
		if (!shared(inner)) continue
		if (entry.isDirectory()) files += count(NodePath.join(folder, entry.name), inner)
		else if (path) files += 1
	}
	return files
}

/** Every shared file under `from` that `to` lacks, as where it is and where its copy goes. */
function missing(from: string, to: string, path = ''): Array<readonly [string, string]> {
	if (!NodeFS.existsSync(from)) return []
	return NodeFS.readdirSync(from, { withFileTypes: true }).flatMap((entry) => {
		const inner = path ? `${path}/${entry.name}` : entry.name
		if (!shared(inner)) return []
		const source = NodePath.join(from, entry.name)
		const target = NodePath.join(to, entry.name)
		if (entry.isDirectory()) return missing(source, target, inner)
		return entry.isFile() && path && !NodeFS.existsSync(target) ? [[source, target] as const] : []
	})
}

/**
 * Copies what `to` lacks from `from`, unless `from` holds as many files as when this last ran:
 * files are only ever added, so an equal count means there is nothing new. `record` keeps the
 * count. A file is never overwritten, so a program's own copy always wins. Returns how many it
 * copied.
 */
async function sync(from: string, to: string, record: string): Promise<number> {
	const files = count(from)
	if (files === 0) return 0
	if (NodeFS.existsSync(record) && NodeFS.readFileSync(record, 'utf8') === String(files)) return 0
	const left = missing(from, to)
	let copied = 0
	const copy = async () => {
		for (let next = left.pop(); next; next = left.pop()) {
			const [source, target] = next
			await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true })
			// Copied beside it, as another checkout may read the folder now or put the same file there.
			const part = NodePath.join(NodePath.dirname(target), `.${NodeCrypto.randomUUID()}`)
			try {
				await NodeFSP.copyFile(source, part, NodeFS.constants.COPYFILE_FICLONE)
				if (NodeFS.existsSync(target)) {
					await NodeFSP.rm(part, { force: true })
					continue
				}
				await NodeFSP.rename(part, target)
				copied += 1
			} catch (error) {
				await NodeFSP.rm(part, { force: true }).catch(() => {})
				// Windows replaces no file that is being read, which is then the same one.
				if (!NodeFS.existsSync(target)) throw error
			}
		}
	}
	await Promise.all(Array.from({ length: COPIES_AT_ONCE }, copy))
	NodeFS.mkdirSync(NodePath.dirname(record), { recursive: true })
	NodeFS.writeFileSync(record, String(files))
	return copied
}

/** Removes the version profiles a program's engine merged, so the current code merges them again. */
export function forgetMergedProfiles(programDir: string): void {
	const versions = NodePath.join(programDir, 'meta', 'versions')
	if (!NodeFS.existsSync(versions)) return
	for (const id of NodeFS.readdirSync(versions)) {
		NodeFS.rmSync(NodePath.join(versions, id, `${id}.json`), { force: true })
	}
}

/** Fills a program's game files from what any checkout downloaded before. */
export function fillGameFiles(primary: string, kind: Kind, programDir: string): Promise<number> {
	const meta = NodePath.join(programDir, 'meta')
	return sync(cache(primary, kind), meta, NodePath.join(meta, '.filled'))
}

/** Keeps what a program downloaded for the next one. Call it only once the program is idle. */
export function keepGameFiles(primary: string, kind: Kind, programDir: string): Promise<number> {
	const meta = NodePath.join(programDir, 'meta')
	return sync(meta, cache(primary, kind), NodePath.join(meta, '.kept'))
}
