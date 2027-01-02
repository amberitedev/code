// What each `check:changed` step reads. A change to it runs the step again, so reading too much costs
// time and reading too little would call a broken checkout checked.

import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

/**
 * What a step reads of a file, by its path from the checkout: its content, or only that it exists, as
 * a TypeScript import of a stylesheet does.
 */
export type Reads = (file: string) => 'content' | 'name' | undefined

const CODE = /\.[cm]?[jt]sx?$|\.jsonc?$/
const RUST_OR_DOCS = /\.(?:rs|md)$|(?:^|\/)Cargo\.(?:toml|lock)$/
/** The installed packages, root settings, and every `package.json`, which says how its folder's files load. */
const ROOT =
	/(?:^|\/)package\.json$|^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig(?:\.effect)?\.json)$/

/** Lint rules look into the files a file imports, and the rules are in this checkout too. */
export const lintReads: Reads = (file) => {
	if (CODE.test(file) || ROOT.test(file) || /(?:^|\/)\.(?:git|oxlint)ignore$/.test(file)) {
		return 'content'
	}
	return RUST_OR_DOCS.test(file) ? undefined : 'name'
}

/** knip asks whether anything uses a file, so every file counts. */
export const knipReads: Reads = (file) => (RUST_OR_DOCS.test(file) ? 'name' : 'content')

/** Vitest then picks the tests. Some read what `cargo metadata` does. */
export const unitTestReads: Reads = (file) =>
	/\.(?:rs|md)$|^Cargo\.lock$/.test(file) ? undefined : 'content'

/**
 * What reaches unit tests with no import that Vitest could record: what is installed, its settings,
 * and the files `import.meta.glob` finds by name.
 */
export const unitTestSetup: Reads = (file) => {
	if (
		/(?:^|\/)(?:package\.json|Cargo\.toml)$|^(?:pnpm-lock\.yaml|vite\.config\.ts|packages\/ui\/src\/icons\/vite\.ts)$/.test(
			file,
		)
	) {
		return 'content'
	}
	return /^(?:apps\/app|packages\/(?:assets|ui))\/.*\.(?:json|svg)$/.test(file) ? 'name' : undefined
}

/** The folder of a workspace package and of every workspace package it depends on, near or far. */
export function packageFolders(
	root: string,
	files: Iterable<string>,
	folder: string,
): ReadonlyArray<string> {
	const manifests = new Map<string, { folder: string; dependencies: ReadonlyArray<string> }>()
	for (const file of files) {
		if (!file.endsWith('/package.json')) continue
		const path = NodePath.join(root, file)
		if (!NodeFS.existsSync(path)) continue
		const manifest = JSON.parse(NodeFS.readFileSync(path, 'utf8')) as {
			readonly name?: string
			readonly [field: string]: unknown
		}
		if (!manifest.name) continue
		manifests.set(manifest.name, {
			folder: NodePath.posix.dirname(file),
			dependencies: ['dependencies', 'devDependencies', 'peerDependencies'].flatMap((field) =>
				Object.entries(manifest[field] ?? {}).flatMap(([name, version]) =>
					String(version).startsWith('workspace:') ? [name] : [],
				),
			),
		})
	}
	const found = new Set<string>()
	const visit = (name: string) => {
		const manifest = manifests.get(name)
		if (!manifest || found.has(manifest.folder)) return
		found.add(manifest.folder)
		for (const dependency of manifest.dependencies) visit(dependency)
	}
	for (const [name, manifest] of manifests) if (manifest.folder === folder) visit(name)
	return [...found]
}

/**
 * The code in `folders`, and what the last typecheck read outside them, which TypeScript lists in
 * `buildInfo`. With no list yet, any code may be read.
 */
export function typecheckReads(
	root: string,
	folders: ReadonlyArray<string>,
	buildInfo: string,
): Reads {
	const listed = typecheckedFiles(root, buildInfo)
	return (file) => {
		if (ROOT.test(file) || listed?.has(file.toLowerCase())) return 'content'
		if (CODE.test(file)) return !listed || inside(folders, file) ? 'content' : undefined
		return inside(folders, file) && !RUST_OR_DOCS.test(file) ? 'name' : undefined
	}
}

/** Everything in `folders` but the docs, and `also`. */
export function testReads(folders: ReadonlyArray<string>, also: ReadonlyArray<string>): Reads {
	return (file) =>
		ROOT.test(file) || also.includes(file) || (!file.endsWith('.md') && inside(folders, file))
			? 'content'
			: undefined
}

/** What `reads` picks of the files, as one hash. */
export function hashInputs(
	contents: ReadonlyMap<string, string>,
	reads: Reads,
	...rest: ReadonlyArray<unknown>
): string {
	const hash = NodeCrypto.createHash('sha256').update(JSON.stringify(rest))
	for (const file of [...contents.keys()].sort()) {
		const read = reads(file)
		if (read) hash.update(`\0${file}\0${read === 'content' ? contents.get(file) : ''}`)
	}
	return hash.digest('hex')
}

/** The installed packages, and the environment variables that our tools and tests read. */
export function environment(root: string): ReadonlyArray<unknown> {
	const installed = NodePath.join(root, 'node_modules', '.pnpm', 'lock.yaml')
	const names =
		/^(?:CI|TZ|PORT_OFFSET|(?:ACCOUNT|AMBERITE|CLOUDFLARE|DEV|GIT_CONFIG|MODRINTH|NODE|TAURI|VITE|VITEST)_.*)$/
	return [
		process.version,
		NodeFS.existsSync(installed)
			? NodeCrypto.hash('sha256', NodeFS.readFileSync(installed))
			: 'none',
		Object.entries(process.env)
			.filter(([name]) => names.test(name))
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	]
}

const inside = (folders: ReadonlyArray<string>, file: string) =>
	folders.some((folder) => file.startsWith(`${folder}/`))

/** Every file the last typecheck read, in lower case, as TypeScript writes them on Windows. */
function typecheckedFiles(root: string, buildInfo: string): ReadonlySet<string> | undefined {
	try {
		const { fileNames } = JSON.parse(
			NodeFS.readFileSync(NodePath.join(root, buildInfo), 'utf8'),
		) as {
			readonly fileNames: ReadonlyArray<string>
		}
		const folder = NodePath.posix.dirname(buildInfo)
		return new Set(fileNames.map((name) => NodePath.posix.join(folder, name).toLowerCase()))
	} catch {
		return undefined
	}
}
