import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { git } from './util.ts'

/** The checkout's submodules, by path from it. */
export function submodules(worktree: string): ReadonlyArray<string> {
	const file = NodePath.join(worktree, '.gitmodules')
	if (!NodeFS.existsSync(file)) return []
	// Read here rather than by `git config`: a start asks several times, and on a busy computer
	// each process takes up to a few seconds.
	return [...NodeFS.readFileSync(file, 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map(
		([, path]) => path!,
	)
}

/**
 * The folders of the JavaScript workspace packages that `rsfx::import!` names in the Rust under
 * `folders`, found by name the way rsfx finds them. Rust compiles their TypeScript in.
 */
export function importedPackages(
	worktree: string,
	folders: ReadonlyArray<string>,
): ReadonlyArray<string> {
	const found = NodeChildProcess.spawnSync(
		'git',
		[
			'grep',
			'--untracked',
			'-h',
			'-o',
			'-E',
			'from "[^".][^"]*"',
			'--',
			...folders.map((folder) => `${folder}/*.rs`),
		],
		{ cwd: worktree, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
	)
	const names = new Set(
		found.stdout.split(/\r?\n/).flatMap((line) => {
			const specifier = /^from "(.+)"$/.exec(line)?.[1]
			if (!specifier) return []
			return [
				specifier
					.split('/')
					.slice(0, specifier.startsWith('@') ? 2 : 1)
					.join('/'),
			]
		}),
	)
	if (names.size === 0) return []
	return git(['ls-files', '-z', '--', 'package.json', '*/package.json'], worktree)
		.split('\0')
		.flatMap((manifest) => {
			if (!manifest) return []
			try {
				const { name } = JSON.parse(
					NodeFS.readFileSync(NodePath.join(worktree, manifest), 'utf8'),
				) as { name?: unknown }
				return typeof name === 'string' && names.has(name) ? [NodePath.posix.dirname(manifest)] : []
			} catch {
				return []
			}
		})
}

type LocalCrate = {
	/** Folders of the local crates it builds with. Development-only ones are left out. */
	readonly dependencies: ReadonlyArray<string>
	/** Folders of the local crates only its tests, examples and benchmarks build with. */
	readonly devDependencies: ReadonlyArray<string>
	/** The features it declares. */
	readonly features: ReadonlyArray<string>
	readonly folder: string
	readonly name: string
	/**
	 * Cargo target flags that select its tests: its library, programs and integration tests, without
	 * those with `test = false`.
	 */
	readonly testTargets: ReadonlyArray<string>
}
const localCratesResults = new Map<string, ReadonlyMap<string, LocalCrate>>()
/**
 * The workspace's crates by folder, as Cargo reports them. Empty when the manifests do not read.
 * With `outside`, every crate built from a path rather than a registry or Git, such as rsfx's in
 * its submodule, which takes resolving the whole dependency graph.
 */
export function localCrates(
	worktree: string,
	options?: { readonly outside: boolean },
): ReadonlyMap<string, LocalCrate> {
	const cacheKey = `${worktree}\0${options?.outside === true}`
	const known = localCratesResults.get(cacheKey)
	if (known) return known
	const metadata = NodeChildProcess.spawnSync(
		'cargo',
		['metadata', ...(options?.outside ? [] : ['--no-deps']), '--offline', '--format-version', '1'],
		{ cwd: worktree, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true },
	)
	const crates = new Map<string, LocalCrate>()
	if (metadata.status === 0) {
		const { packages } = JSON.parse(metadata.stdout) as {
			packages: ReadonlyArray<{
				dependencies: ReadonlyArray<{ kind: string | null; path?: string }>
				features: Readonly<Record<string, unknown>>
				manifest_path: string
				name: string
				source: string | null
				targets: ReadonlyArray<{ kind: ReadonlyArray<string>; name: string; test: boolean }>
			}>
		}
		for (const crate of packages) {
			if (crate.source !== null) continue
			const folder = NodePath.dirname(crate.manifest_path)
			const local = (dev: boolean) =>
				crate.dependencies.flatMap((dependency) =>
					dependency.path && (dependency.kind === 'dev') === dev ? [dependency.path] : [],
				)
			crates.set(folder, {
				dependencies: local(false),
				devDependencies: local(true),
				features: Object.keys(crate.features),
				folder,
				name: crate.name,
				testTargets: crate.targets.flatMap((target) =>
					target.kind.includes('lib')
						? ['--lib']
						: target.kind.includes('bin')
							? ['--bin', target.name]
							: target.kind.includes('test') && target.test
								? ['--test', target.name]
								: [],
				),
			})
		}
	}
	localCratesResults.set(cacheKey, crates)
	return crates
}
