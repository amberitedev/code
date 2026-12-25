import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import type { ProgramBuild } from './programs.ts'
import { rustcVersion, rustcWrapper } from './rustc-wrapper.ts'
import {
	CARGO_RUNNING,
	CARGO_STARTED,
	cargoRunning,
	cargoStart,
	dropOtherRust,
	seedBuildOutput,
} from './seed.ts'
import { log, pipeOutput, type RunSpec } from './util.ts'

/** Whether Cargo succeeded. */
export async function runCargo(
	spec: RunSpec,
	build: Pick<ProgramBuild, 'cwd' | 'env' | 'targetDir'>,
	builds: Set<NodeChildProcess.ChildProcess>,
	args: ReadonlyArray<string>,
	stopped: () => boolean = () => false,
): Promise<boolean> {
	const env = cargoEnv({ ...spec.env, ...build.env, CARGO_TARGET_DIR: build.targetDir })
	const rust = rustcVersion(build.cwd, env)
	dropOtherRust(build.targetDir, spec.label, rust)
	if (!NodeFS.existsSync(NodePath.join(build.targetDir, 'debug'))) {
		await seedBuildOutput(build.cwd, build.targetDir, spec.label, rust, stopped)
		if (stopped()) return false
	}
	NodeFS.mkdirSync(build.targetDir, { recursive: true })
	cargoRunning(build.targetDir)
	// The marker first: a copy that read the old `CARGO_STARTED` then sees the new one.
	const running = NodePath.join(
		build.targetDir,
		`${CARGO_RUNNING}.${process.pid}.${NodeCrypto.randomUUID()}`,
	)
	NodeFS.writeFileSync(running, '')
	try {
		// Not in CI, which always builds in one folder, nor over a wrapper the environment names.
		if (rust && !env.CI && !env.RUSTC_WRAPPER) {
			env.RUSTC_WRAPPER = rustcWrapper(build.cwd, build.targetDir, rust, env)
		}
		NodeFS.writeFileSync(NodePath.join(build.targetDir, CARGO_STARTED), cargoStart(rust))
		const child = NodeChildProcess.spawn('cargo', args, {
			cwd: build.cwd,
			detached: process.platform !== 'win32',
			env,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		})
		builds.add(child)
		try {
			// Cargo can outlive this process when it is killed, and keeps writing.
			NodeFS.writeFileSync(running, String(child.pid ?? ''))
		} catch {
			// The marker still names this process, which waits for Cargo below.
		}
		// Compiles started by any checkout run behind whatever the person is doing. Windows gives
		// the compiler processes Cargo starts the same priority.
		try {
			if (child.pid) NodeOS.setPriority(child.pid, NodeOS.constants.priority.PRIORITY_BELOW_NORMAL)
		} catch {
			// Already finished.
		}
		pipeOutput(child.stdout, spec.label, process.stdout)
		pipeOutput(child.stderr, spec.label, process.stderr)
		const code = await new Promise<number>((resolve) => {
			child.once('error', (error) => {
				log('error', `Could not start cargo: ${error.message}`)
				resolve(1)
			})
			child.once('close', (exitCode) => resolve(exitCode ?? 1))
		})
		builds.delete(child)
		return code === 0
	} finally {
		try {
			NodeFS.rmSync(running, { force: true })
		} catch {
			// Held open for a moment, as Windows does: `cargoRunning` removes it later.
		}
	}
}

/**
 * What Cargo runs with: half the cores, so the computer stays usable. `RUSTC_BOOTSTRAP` changes
 * every crate's fingerprint, so one shell that sets it would compile everything again, and the next
 * shell without it again.
 */
function cargoEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const { RUSTC_BOOTSTRAP: _, ...rest } = env
	const jobs = env.CI ? undefined : String(Math.ceil(NodeOS.availableParallelism() / 2))
	return { CARGO_BUILD_JOBS: jobs, ...rest }
}
