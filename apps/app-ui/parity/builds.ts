// Static builds of both UIs, made the way the App ships them and pointed at the fake's hosts.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { ORIGINS } from './fake/world.ts'
import type { StaticFile } from './session.ts'

/** Everything the old UI's build reads. It never changes on purpose, so one build per machine. */
const OLD_SOURCES = [
	'apps/app-frontend',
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

/** Where builds are kept for every checkout on this machine. */
export function machineCache(...parts: ReadonlyArray<string>): string {
	const root = process.env.LOCALAPPDATA ?? NodePath.join(NodeOS.homedir(), '.cache')
	return NodePath.join(root, 'amberite', 'parity', ...parts)
}

function git(worktree: string, args: ReadonlyArray<string>): string {
	return NodeChildProcess.execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).trim()
}

/** The old UI's build for its sources as committed, made once and shared. */
export function oldBuild(worktree: string): string {
	if (git(worktree, ['status', '--porcelain', '--', ...OLD_SOURCES]) !== '') {
		throw new Error(
			`The old UI has uncommitted changes in ${OLD_SOURCES.join(', ')}; it is the reference`,
		)
	}
	const trees = git(worktree, ['rev-parse', ...OLD_SOURCES.map((path) => `HEAD:${path}`)])
	const key = NodeCrypto.createHash('sha256').update(trees).digest('hex').slice(0, 16)
	const dir = machineCache('builds', `old-${key}`)
	if (NodeFS.existsSync(NodePath.join(dir, 'index.html'))) return dir
	console.log('[parity] building the old UI')
	const temporary = `${dir}.${process.pid}`
	viteBuild(NodePath.join(worktree, 'apps', 'app-frontend'), temporary)
	// Another checkout may have finished the same build meanwhile; either copy is the same.
	try {
		NodeFS.renameSync(temporary, dir)
	} catch {
		NodeFS.rmSync(temporary, { recursive: true, force: true })
	}
	return dir
}

/** The new UI's build from this checkout as it is now. */
export function newBuild(worktree: string, data: string): string {
	const dir = NodePath.join(data, 'parity-builds', 'new')
	console.log('[parity] building the new UI')
	viteBuild(NodePath.join(worktree, 'apps', 'app-ui'), dir)
	return dir
}

function viteBuild(cwd: string, outDir: string): void {
	const result = NodeChildProcess.spawnSync(
		'vp',
		['build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'],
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
			body: NodeFS.readFileSync(full),
		})
	}
	return files
}
