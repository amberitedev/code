#!/usr/bin/env node

// Prepares a checkout; safe to run again. t3.json runs it before the install, so it can only import
// Node and files that import only Node. A `running` .data/setup.json whose pid is gone means setup
// was killed. `vp run dev` runs it with --if-needed: that waits for a setup in progress, and sets
// up again only when that failed or the checkout moved to other dependencies since.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import {
	fetchPrograms,
	processIsRunning,
	readSharedEnv,
	recordTiming,
} from '../packages/prewarm/src/index.ts'

/** `.data/setup.json`. */
type SetupStatus = {
	readonly status: 'running' | 'done' | 'failed'
	readonly pid?: number
	readonly startedAt?: string
	/** What was installed, as `dependencies()` names it. */
	readonly dependencies?: string
}

const RSFX = 'packages/effect-rs'

const worktree = NodePath.resolve(import.meta.dirname, '..')
const data = NodePath.join(worktree, '.data')
const statusPath = NodePath.join(data, 'setup.json')
const startedAt = new Date().toISOString()
const started = performance.now()
const ms: Record<string, number> = {}
let error = ''
let cancelled = false
let finished = false

const ifNeeded = process.argv.includes('--if-needed')
const last = readStatus()
let keepRsfx = false
if (ifNeeded) {
	const settled = await settledSetup()
	const installedByHand = !settled && NodeFS.existsSync(NodePath.join(worktree, 'node_modules'))
	if (installedByHand) process.exit(0)
	if (settled?.status === 'done' && settled.dependencies === dependencies()) process.exit(0)
	// Setup leaves rsfx on no branch, so one means someone is working on it.
	keepRsfx = rsfxBranch() !== ''
	console.log(
		settled?.status === 'done'
			? '[setup] this checkout has other dependencies than setup installed; installing them'
			: '[setup] this checkout is not set up; doing it now',
	)
}

NodeFS.mkdirSync(data, { recursive: true })
writeStatus('running')
// Every way out ends with a final status, so an agent never waits on a setup that is gone. A hard
// kill skips this, which the dead pid shows.
process.on('uncaughtExceptionMonitor', (thrown) => {
	error = thrown instanceof Error ? (thrown.stack ?? thrown.message) : String(thrown)
})
process.on('exit', (code) => finish(code === 0))
let install: NodeChildProcess.ChildProcess | undefined
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
	process.on(signal, () => {
		cancelled = true
		error = `Cancelled by ${signal}.`
		// The install ends on the signal, and setup exits once it has.
		if (install) stopInstall(install, signal)
		else process.exit(1)
	})
}

const installed = await timed('install', installCurrent)

if (installed === undefined || cancelled) {
	process.exitCode = 1
	console.log('[setup] failed. Fix the error above, then run: vp run setup')
} else {
	finish(true)
	console.log('[setup] done')
	// `dev` is about to look for them itself.
	if (!ifNeeded) await prefetchPrograms()
}

/**
 * Installs what the checkout's commit asks for, again when it moved to another one meanwhile, as a
 * new worktree does when its agent checks out a branch at once. Returns what it installed.
 */
async function installCurrent(): Promise<string | undefined> {
	for (;;) {
		const wanted = dependencies()
		const done = await installDependencies()
		if (cancelled) return undefined
		if (dependencies() === wanted) return done ? wanted : undefined
		console.log('[setup] the checkout moved to other dependencies meanwhile; installing again')
	}
}

async function prefetchPrograms(): Promise<void> {
	try {
		const paths = { primary: primaryWorktree(worktree), worktree }
		console.log('[setup] looking for the App and Core CI built. Everything else is ready.')
		const found = await fetchPrograms(paths, readSharedEnv(paths))
		console.log(
			found
				? '[setup] the App and Core are ready'
				: '[setup] CI has no App and Core for this Rust; vp run dev builds them',
		)
	} catch (thrown) {
		// `dev` looks for them again, and says what is wrong.
		console.log(`[setup] could not look for the App and Core: ${String(thrown)}`)
	}
}

/** The last setup, once it no longer runs. `undefined` when this checkout never had one. */
async function settledSetup(): Promise<SetupStatus | undefined> {
	let status = last
	// Windows can give a killed setup's PID to another process, so no setup counts as running for long.
	const running = () =>
		status?.status === 'running' &&
		status.pid &&
		processIsRunning(status.pid) &&
		Date.now() - Date.parse(status.startedAt ?? '') < 30 * 60_000
	if (running()) console.log('[setup] waiting for the setup in progress')
	while (running()) {
		await new Promise((resolve) => setTimeout(resolve, 250))
		// Windows refuses a read while the file is being replaced.
		status = readStatus() ?? status
	}
	return status
}

/** Names what the checkout's commit has setup install: its packages and rsfx. */
function dependencies(): string {
	return git(['ls-tree', 'HEAD', '--', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', RSFX], worktree)
		.split('\n')
		.map((entry) => entry.split(/\s/)[2])
		.join(' ')
}

function rsfxBranch(): string {
	const folder = NodePath.join(worktree, RSFX)
	// Before it is checked out, git would answer for this checkout instead.
	if (!NodeFS.existsSync(NodePath.join(folder, '.git'))) return ''
	return git(['branch', '--show-current'], folder)
}

// rsfx is a submodule, and the install links packages from it, so it is checked out first.
// Both write the shared .git/config, so two worktrees set up at once can collide. One retry clears
// that. A stale lockfile fails instead of being rewritten, and with stdin closed a prompt fails
// instead of waiting forever.
async function installDependencies(): Promise<boolean> {
	for (const attempt of [1, 2]) {
		if (cancelled) return false
		const install = `${keepRsfx ? '' : 'git submodule update --init && '}vp i --frozen-lockfile -- --yes`
		if ((await run(install)) === 0) {
			return true
		}
		if (cancelled) return false
		error = 'The install failed. Its output is in the setup terminal.'
		console.error(`[setup] install failed${attempt === 1 ? '; retrying once' : ''}`)
	}
	return false
}

// Output goes straight to the terminal: the data copy blocks this process, and a piped install
// would stall behind it.
function run(command: string): Promise<number> {
	return new Promise((resolve) => {
		// The shell resolves vp.cmd on Windows.
		const child = NodeChildProcess.spawn(command, {
			cwd: worktree,
			shell: true,
			// Its own process group off Windows, so a cancel can stop the shell and vp together.
			detached: process.platform !== 'win32',
			stdio: ['ignore', 'inherit', 'inherit'],
		})
		install = child
		child.once('error', () => resolve(1))
		child.once('close', (code) => {
			install = undefined
			resolve(code ?? 1)
		})
	})
}

// Killing only the shell would leave vp installing, and a retry could start a second install.
function stopInstall(child: NodeChildProcess.ChildProcess, signal: NodeJS.Signals): void {
	if (child.pid === undefined) return
	if (process.platform === 'win32') {
		NodeChildProcess.spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
	} else {
		process.kill(-child.pid, signal)
	}
}

async function timed<T>(step: string, work: () => Promise<T>): Promise<T> {
	const start = performance.now()
	try {
		return await work()
	} finally {
		ms[step] = Math.round(performance.now() - start)
	}
}

/** Writes the final status and the timing, once. What runs afterwards no longer changes them. */
function finish(ok: boolean): void {
	if (finished) return
	finished = true
	const result = cancelled ? 'cancelled' : ok ? 'ok' : 'failed'
	writeStatus(result === 'ok' ? 'done' : 'failed')
	ms.total = Math.round(performance.now() - started)
	recordTiming(primaryWorktree(worktree), {
		kind: 'setup',
		worktree,
		branch: currentBranch(),
		result,
		ms,
	})
}

function readStatus(): SetupStatus | undefined {
	try {
		return JSON.parse(NodeFS.readFileSync(statusPath, 'utf8'))
	} catch {
		return undefined
	}
}

function writeStatus(status: SetupStatus['status']): void {
	const finishedAt = status === 'running' ? undefined : new Date().toISOString()
	const details =
		status === 'running'
			? { pid: process.pid }
			: status === 'failed'
				? { error }
				: { dependencies: installed }
	// Replaced whole, so an agent reading it mid-write never sees half a file.
	const partial = `${statusPath}.partial`
	NodeFS.writeFileSync(
		partial,
		`${JSON.stringify({ status, startedAt, finishedAt, ...details }, null, '\t')}\n`,
	)
	NodeFS.renameSync(partial, statusPath)
}

function currentBranch(): string {
	try {
		return git(['branch', '--show-current'], worktree)
	} catch {
		return ''
	}
}

function primaryWorktree(cwd: string): string {
	const output = git(['worktree', 'list', '--porcelain'], cwd)
	const first = output
		.split(/\r?\n/)
		.find((line) => line.startsWith('worktree '))
		?.slice('worktree '.length)
	return NodePath.resolve(first ?? cwd)
}

function git(args: ReadonlyArray<string>, cwd: string): string {
	const result = NodeChildProcess.spawnSync('git', args, { cwd, encoding: 'utf8' })
	if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
	return result.stdout.trim()
}
