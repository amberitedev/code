// What the scripts need to know about a checkout. Setup runs before the install, so this imports
// only Node.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeUtil from 'node:util'

/** A checkout, and the primary checkout whose `target` and `.data` every checkout shares. */
export type Checkout = {
	readonly primary: string
	readonly worktree: string
}

/** The committed `packages/engine` settings file the Rust builds compile in, as they pick it. */
function engineEnvFile(env: NodeJS.ProcessEnv = process.env): string {
	return `.env.${env.AMBERITE_ENV ?? 'prod'}`
}

export function programFile(name: string): string {
	return process.platform === 'win32' ? `${name}.exe` : name
}

function readEnv(path: string): NodeJS.ProcessEnv {
	if (!NodeFS.existsSync(path)) return {}
	return NodeUtil.parseEnv(NodeFS.readFileSync(path, 'utf8'))
}

/** Settings from a checkout's env files, overridden by the environment. */
export function readSharedEnv(paths: Checkout): NodeJS.ProcessEnv {
	return {
		...readEnv(NodePath.join(paths.worktree, 'packages', 'engine', engineEnvFile())),
		...readEnv(NodePath.join(paths.primary, '.env.local')),
		...readEnv(NodePath.join(paths.primary, 'apps', 'core', '.env.local')),
		...readEnv(NodePath.join(paths.worktree, '.env.local')),
		// Cores read server profiles from this checkout, so a change to them needs no push.
		AMBERITE_SERVER_META_URL: NodePath.join(paths.worktree, 'meta') + NodePath.sep,
		...process.env,
	}
}

export function processIsRunning(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// Running, as another user or elevated.
		return error instanceof Error && 'code' in error && error.code === 'EPERM'
	}
}

/** A line of `.data/timings.jsonl` in the primary checkout. prewarm writes those of builds and tests. */
type Timing = {
	readonly kind: 'setup' | 'dev' | 'fixture'
	readonly worktree: string
	readonly result: 'ok' | 'failed' | 'cancelled'
	/** Milliseconds per step, plus `total`. */
	readonly ms: Readonly<Record<string, number>>
	readonly [detail: string]: unknown
}

/** Appends `timing`. A log that cannot be written never fails the step it describes. */
export function recordTiming(primary: string, timing: Timing): void {
	try {
		const file = NodePath.join(primary, '.data', 'timings.jsonl')
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		// One spelling per worktree, so lines group by it.
		const line = {
			at: new Date().toISOString(),
			...timing,
			worktree: NodePath.resolve(timing.worktree),
		}
		NodeFS.appendFileSync(file, `${JSON.stringify(line)}\n`)
	} catch {
		// Read-only or missing primary checkout.
	}
}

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

/**
 * Every file under `paths`, relative to the checkout with `/`, and its content as Git would
 * store it, so the same content gives the same hash whether it is committed, staged, edited, or new.
 */
export function inputContents(worktree: string, paths: ReadonlyArray<string>): Map<string, string> {
	const contents = new Map<string, string>()
	for (const entry of git(['ls-files', '-s', '-z', '--', ...paths], worktree).split('\0')) {
		const [details, file] = entry.split('\t')
		if (details && file) contents.set(file, details.split(' ')[1]!)
	}
	const edited = git(['ls-files', '-m', '-o', '--exclude-standard', '-z', '--', ...paths], worktree)
		.split('\0')
		.filter(Boolean)
	// Git lists a submodule as one commit, which misses its edits, so its own files are hashed.
	const within = submodules(worktree).filter((submodule) =>
		paths.some(
			(input) => input === '.' || submodule === input || submodule.startsWith(`${input}/`),
		),
	)
	const present = edited.filter(
		(file) => !within.includes(file) && NodeFS.existsSync(NodePath.join(worktree, file)),
	)
	for (const file of edited) contents.delete(file)
	for (const submodule of within) {
		contents.delete(submodule)
		const folder = NodePath.join(worktree, submodule)
		if (!NodeFS.existsSync(NodePath.join(folder, '.git'))) contents.set(submodule, 'missing')
		else {
			const files = inputContents(folder, ['.'])
			for (const [file, hash] of files) contents.set(`${submodule}/${file}`, hash)
		}
	}
	if (present.length > 0) {
		const hashes = git(['hash-object', '--stdin-paths'], worktree, present.join('\n')).split('\n')
		present.forEach((file, index) => contents.set(file, hashes[index]!.trim()))
	}
	return contents
}

function git(args: ReadonlyArray<string>, cwd: string, input?: string): string {
	return NodeChildProcess.execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		maxBuffer: 256 * 1024 * 1024,
		windowsHide: true,
	}).trim()
}
