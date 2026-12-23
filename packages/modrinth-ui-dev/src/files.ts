import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

/** `path` inside `root`, refusing one that leads out of it. */
export function inside(root: string, path: string): string {
	const full = NodePath.resolve(root, `./${path}`)
	const away = NodePath.relative(root, full)
	if (away.startsWith('..') || NodePath.isAbsolute(away))
		throw new Error(`${path} is outside ${root}`)
	return full
}

export function writeFile(root: string, path: string, bytes: Uint8Array | string): void {
	const file = inside(root, path)
	NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
	NodeFS.writeFileSync(file, bytes)
}

export function moveFile(root: string, source: string, destination: string): void {
	const target = inside(root, destination)
	NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true })
	NodeFS.renameSync(inside(root, source), target)
}

/** A folder's entries, in the shape both Modrinth's instances and its servers answer. */
export function listFiles(root: string, path: string) {
	const folder = inside(root, path)
	if (!NodeFS.existsSync(folder)) return []
	return NodeFS.readdirSync(folder, { withFileTypes: true }).map((entry) => {
		const file = NodePath.join(folder, entry.name)
		const stats = NodeFS.statSync(file)
		return {
			name: entry.name,
			path: NodePath.posix.join(path, entry.name),
			modified: Math.floor(stats.mtimeMs / 1000),
			created: Math.floor(stats.birthtimeMs / 1000),
			...(entry.isDirectory()
				? { type: 'directory', count: NodeFS.readdirSync(file).length }
				: { type: 'file', size: stats.size }),
		}
	})
}
