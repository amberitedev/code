// Static builds of both UIs, made the way the App ships them and pointed at the fake's hosts.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import * as NodeURL from 'node:url'

import { ORIGINS } from './fake/world.ts'
import type { StaticFile } from './session.ts'

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))

/** Everything the old UI's build reads. It never changes on purpose, so one build per machine. */
const OLD_SOURCES = [
	'apps/app-frontend',
	'apps/app-ui/parity/old.vite.config.ts',
	'packages/ui',
	'packages/api-client',
	'packages/assets',
	'packages/contracts/ts',
]

const TYPES: Record<string, string> = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.woff2': 'font/woff2',
	'.woff': 'font/woff',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.ico': 'image/x-icon',
	'.wasm': 'application/wasm',
}

/**
 * A hash of the harness's own code, without the states and the client: what a server and a cached
 * capture were made by.
 */
export function harnessVersion(): string {
	const hash = NodeCrypto.createHash('sha256')
	for (const dir of [here, NodePath.join(here, 'fake')]) {
		for (const name of NodeFS.readdirSync(dir).sort()) {
			if (!name.endsWith('.ts') || name === 'run.ts' || name === 'states.ts') continue
			hash.update(name).update(NodeFS.readFileSync(NodePath.join(dir, name)))
		}
	}
	return hash.digest('hex').slice(0, 16)
}

/** Where builds are kept for every checkout on this machine. */
export function machineCache(...parts: ReadonlyArray<string>): string {
	const root = process.env.LOCALAPPDATA ?? NodePath.join(NodeOS.homedir(), '.cache')
	return NodePath.join(root, 'amberite', 'parity', ...parts)
}

/** How long a cached build or capture is kept after it was last used. */
const KEEP_MS = 3 * 24 * 60 * 60_000

/** Marks a cached entry as used, so `pruneMachineCache` keeps it. */
export function used(path: string): void {
	const now = new Date()
	NodeFS.utimesSync(path, now, now)
}

/** Removes cached builds, captures and fakes nothing has used for `KEEP_MS`. */
export function pruneMachineCache(): void {
	for (const kind of ['builds', 'old', 'fake']) {
		const dir = machineCache(kind)
		if (!NodeFS.existsSync(dir)) continue
		for (const name of NodeFS.readdirSync(dir)) {
			const path = NodePath.join(dir, name)
			if (Date.now() - NodeFS.statSync(path).mtimeMs > KEEP_MS) {
				NodeFS.rmSync(path, { recursive: true, force: true })
			}
		}
	}
}

function git(worktree: string, args: ReadonlyArray<string>): string {
	return NodeChildProcess.execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).trim()
}

/** The old UI's build for its sources as committed, made once and shared. */
export async function oldBuild(worktree: string): Promise<string> {
	if (git(worktree, ['status', '--porcelain', '--', ...OLD_SOURCES]) !== '') {
		throw new Error(
			`The old UI has uncommitted changes in ${OLD_SOURCES.join(', ')}; it is the reference`,
		)
	}
	const trees = git(worktree, ['rev-parse', ...OLD_SOURCES.map((path) => `HEAD:${path}`)])
	const key = NodeCrypto.createHash('sha256').update(trees).digest('hex').slice(0, 16)
	const dir = machineCache('builds', `old-${key}`)
	const built = () => NodeFS.existsSync(NodePath.join(dir, 'index.html'))
	if (built()) {
		used(dir)
		return dir
	}
	await buildSlot(() => {
		// Another checkout may have made it while this one waited.
		if (built()) return
		console.log('[parity] building the old UI')
		const temporary = `${dir}.${process.pid}`
		viteBuild(
			NodePath.join(worktree, 'apps', 'app-frontend'),
			temporary,
			NodePath.join(worktree, 'apps', 'app-ui', 'parity', 'old.vite.config.ts'),
		)
		// Another checkout may have finished the same build meanwhile; either copy is the same.
		try {
			NodeFS.renameSync(temporary, dir)
		} catch {
			NodeFS.rmSync(temporary, { recursive: true, force: true })
		}
	})
	return dir
}

/** The new UI's build from this checkout as it is now. */
export async function newBuild(worktree: string, data: string): Promise<string> {
	const dir = NodePath.join(data, 'parity-builds', 'new')
	await buildSlot(() => {
		console.log('[parity] building the new UI')
		viteBuild(NodePath.join(worktree, 'apps', 'app-ui'), dir)
	})
	return dir
}

/** About what one Vite build of either UI takes at its peak. */
const BUILD_BYTES = 1.5 * 2 ** 30
/** Left free for everything else on the machine, by builds and the server's tabs alike. */
export const RESERVE_BYTES = 512 * 2 ** 20

/**
 * Runs `build` once the machine has room for it. Builds from every checkout share slots, one lock
 * file each, as many as free memory allows and always at least one, so a full machine builds one
 * at a time instead of running out of memory.
 */
async function buildSlot(build: () => void): Promise<void> {
	const dir = machineCache('locks')
	NodeFS.mkdirSync(dir, { recursive: true })
	let waited = false
	for (;;) {
		const slots = Math.max(1, Math.floor((NodeOS.freemem() - RESERVE_BYTES) / BUILD_BYTES))
		for (let slot = 0; slot < slots; slot++) {
			const lock = NodePath.join(dir, `build-${slot}.lock`)
			if (!claimLock(lock)) continue
			try {
				return build()
			} finally {
				NodeFS.rmSync(lock, { force: true })
			}
		}
		if (!waited) {
			const free = (NodeOS.freemem() / 2 ** 30).toFixed(1)
			console.log(`[parity] waiting for another build on this machine to end (${free}GB free)`)
			waited = true
		}
		await new Promise((resolve) => setTimeout(resolve, 1_000))
	}
}

/**
 * Takes the lock file at `path` for this process. A lock whose process is gone was left by a
 * crash, so it is taken over.
 */
export function claimLock(path: string): boolean {
	try {
		NodeFS.writeFileSync(path, String(process.pid), { flag: 'wx' })
		return true
	} catch {}
	let holder: number
	try {
		holder = Number(NodeFS.readFileSync(path, 'utf8'))
	} catch {
		// Let go of meanwhile.
		return claimLock(path)
	}
	// Taken a moment ago and not written yet.
	if (!(holder > 0)) return false
	try {
		process.kill(holder, 0)
		return false
	} catch {
		NodeFS.rmSync(path, { force: true })
		return claimLock(path)
	}
}

function viteBuild(cwd: string, outDir: string, config?: string): void {
	const result = NodeChildProcess.spawnSync(
		'vp',
		[
			'build',
			'--outDir',
			outDir,
			'--emptyOutDir',
			'--logLevel',
			'warn',
			...(config ? ['--config', config] : []),
		],
		{
			cwd,
			shell: true,
			stdio: 'inherit',
			windowsHide: true,
			env: {
				...process.env,
				VITE_ACCOUNT_API_URL: ORIGINS.backend,
				// Tauri's Windows target, as the App ships it.
				TAURI_ENV_PLATFORM: 'windows',
			},
		},
	)
	if (result.status !== 0) throw new Error(`Building ${cwd} failed`)
}

/** Every file in a build, by its path in the page's URL. */
export function readBuild(dir: string): ReadonlyMap<string, StaticFile> {
	const files = new Map<string, StaticFile>()
	for (const entry of NodeFS.readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue
		const full = NodePath.join(entry.parentPath, entry.name)
		const path = `/${NodePath.relative(dir, full).split(NodePath.sep).join('/')}`
		files.set(path, {
			type: TYPES[NodePath.extname(entry.name)] ?? 'application/octet-stream',
			path: full,
		})
	}
	return files
}
