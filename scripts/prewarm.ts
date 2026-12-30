// Runs prewarm, which compiles the Rust here and starts a new checkout from what another one
// compiled: https://github.com/ilaigibb/prewarm. Its settings are in prewarm.toml. Setup runs this
// before the install, so it imports only Node.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { programFile, type Checkout } from './checkout.ts'

const REPOSITORY = 'https://github.com/ilaigibb/prewarm'
const COMMIT = 'f6cf4bd51ce13eea4039c58449fec7d437abb522'

/** The program, installed once per version for every checkout. */
export function prewarm(checkout: Checkout): string {
	const root = NodePath.join(checkout.primary, 'target', 'prewarm', COMMIT.slice(0, 12))
	const program = NodePath.join(root, 'bin', programFile('prewarm'))
	if (NodeFS.existsSync(program)) return program
	process.stderr.write('[prewarm] installing it, once per version\n')
	const args = ['install', '--quiet', '--locked', '--git', REPOSITORY, '--rev', COMMIT]
	const installed = NodeChildProcess.spawnSync('cargo', [...args, '--root', root], {
		cwd: checkout.worktree,
		// Standard output holds the answer of the command it is installed for.
		stdio: ['ignore', 2, 2],
		windowsHide: true,
	})
	// Two checkouts can install it at once, and the second one then finds it there.
	if (installed.status !== 0 && !NodeFS.existsSync(program))
		throw new Error(
			`prewarm did not install. ${installed.error?.message ?? 'Cargo said why above.'}`,
		)
	return program
}

/** Runs a prewarm command in this terminal, to its exit code. */
export function runPrewarm(checkout: Checkout, args: ReadonlyArray<string>): number {
	const run = NodeChildProcess.spawnSync(prewarm(checkout), args, {
		cwd: checkout.worktree,
		stdio: 'inherit',
	})
	return run.status ?? 1
}

/** What a prewarm command answers on standard output. `undefined` when it failed. */
export function askPrewarm(checkout: Checkout, args: ReadonlyArray<string>): string | undefined {
	const run = NodeChildProcess.spawnSync(prewarm(checkout), args, {
		cwd: checkout.worktree,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit'],
		windowsHide: true,
	})
	return run.status === 0 ? run.stdout.trim() : undefined
}
