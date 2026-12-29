import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeReadline from 'node:readline'
import * as NodeUtil from 'node:util'

const execFile = NodeUtil.promisify(NodeChildProcess.execFile)

export class PrewarmError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PrewarmError'
	}
}

/** A checkout to build, and the primary checkout whose `target` every checkout shares. */
export type Checkout = {
	readonly primary: string
	readonly worktree: string
}

/** Who asked for a Cargo run, for its log lines, and the environment Cargo runs with. */
export type RunSpec = {
	readonly env: NodeJS.ProcessEnv
	readonly label: string
}

type LogLevel = 'error' | 'info' | 'warning'

export function log(level: LogLevel, message: string): void {
	const destination = level === 'error' ? process.stderr : process.stdout
	destination.write(`[prewarm] ${message}\n`)
}

/** Prints Cargo's output under `label`, without its progress bars and repeated lines. */
export function pipeOutput(
	stream: NodeJS.ReadableStream | null,
	label: string,
	destination: NodeJS.WritableStream,
): void {
	if (!stream) return
	const lines = NodeReadline.createInterface({ input: stream })
	let previousLine = ''
	lines.on('line', (line) => {
		const plainLine = NodeUtil.stripVTControlCharacters(line).trimEnd()
		if (!plainLine.trim() || isNoisyProgressLine(plainLine) || plainLine === previousLine) return
		previousLine = plainLine
		const displayedLine =
			plainLine.length > 4_000 ? `${plainLine.slice(0, 4_000)} … truncated` : line.trimEnd()
		destination.write(`[${label}] ${displayedLine}\n`)
	})
}

function isNoisyProgressLine(line: string): boolean {
	return (
		/^\s*Finished\s+/.test(line) ||
		/^\s*(?:Building|Checking|Fetch)\s+\[[= >-]+\]/.test(line) ||
		// The timing log keeps what the report said, then removes it.
		/^\s*Timing report saved to /.test(line)
	)
}

export function git(args: ReadonlyArray<string>, cwd: string, input?: string): string {
	const result = NodeChildProcess.spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		maxBuffer: 256 * 1024 * 1024,
		windowsHide: true,
	})
	if (result.status !== 0) {
		throw new PrewarmError(result.stderr.trim() || `git ${args.join(' ')} failed.`)
	}
	return result.stdout.trim()
}

/** `git`, beside others: listing several checkouts one after another takes seconds. */
export async function gitBeside(args: ReadonlyArray<string>, cwd: string): Promise<string> {
	const options = { cwd, maxBuffer: 256 * 1024 * 1024, windowsHide: true }
	const { stdout } = await execFile('git', args, options)
	return stdout.trim()
}

export function currentBranch(worktree: string): string {
	return git(['branch', '--show-current'], worktree) || NodePath.basename(worktree)
}

/** The committed `packages/engine` settings file the Rust builds compile in, as they pick it. */
export function engineEnvFile(env: NodeJS.ProcessEnv = process.env): string {
	return `.env.${env.AMBERITE_ENV ?? 'prod'}`
}

export function programFile(name: string): string {
	return process.platform === 'win32' ? `${name}.exe` : name
}

export function readEnv(path: string): NodeJS.ProcessEnv {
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

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function samePath(left: string, right: string): boolean {
	const normalize = (value: string) => {
		const resolved = NodePath.resolve(value)
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved
	}
	return normalize(left) === normalize(right)
}

export function processIsRunning(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// Running, as another user or elevated.
		return isRecord(error) && error.code === 'EPERM'
	}
}
