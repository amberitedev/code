import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { log, programFile } from './util.ts'

/** How the compiled `rustc-wrapper.rs` files in a build output start, before their hash. */
export const WRAPPER = 'rustc-wrapper-'

/** What `rustc -vV` prints in this checkout, or `undefined` when it cannot run, as Cargo then says. */
export function rustcVersion(cwd: string, env: NodeJS.ProcessEnv): string | undefined {
	try {
		return run('rustc', ['-vV'], cwd, env)
	} catch {
		return undefined
	}
}

/**
 * `rustc-wrapper.rs`, compiled once per compiler version and tried on an empty crate. Undefined
 * when this compiler does not take it: Cargo then builds without it, and a new checkout's first
 * edit of a crate compiles all of that crate.
 */
export function rustcWrapper(
	cwd: string,
	targetDir: string,
	version: string,
	env: NodeJS.ProcessEnv,
): string | undefined {
	const source = NodePath.join(import.meta.dirname, 'rustc-wrapper.rs')
	let scratch: string | undefined
	try {
		const hash = NodeCrypto.createHash('sha256')
			.update(NodeFS.readFileSync(source))
			.update(version)
			.digest('hex')
		const wrapper = NodePath.join(targetDir, programFile(`${WRAPPER}${hash.slice(0, 12)}`))
		if (NodeFS.existsSync(wrapper)) return wrapper
		// In the build output, so a compiler from `rust-toolchain.toml` is the checkout's.
		scratch = NodeFS.mkdtempSync(NodePath.join(targetDir, 'rustc-wrapper.'))
		const built = NodePath.join(scratch, programFile('wrapper'))
		run('rustc', ['--edition', '2024', '--crate-name', 'wrapper', '-o', built, source], cwd, env)
		const empty = NodePath.join(scratch, 'empty.rs')
		NodeFS.writeFileSync(empty, '')
		const out = NodePath.join(scratch, 'out')
		run(
			built,
			['rustc', '--crate-type', 'lib', '-C', 'incremental=data', '--out-dir', out, empty],
			scratch,
			env,
		)
		try {
			NodeFS.renameSync(built, wrapper)
		} catch (error) {
			// Another run may have placed it first and have it open.
			if (!NodeFS.existsSync(wrapper)) throw error
		}
		return wrapper
	} catch (error) {
		log(
			'warning',
			`This Rust compiler does not take rustc-wrapper.rs, so the first edit of each crate in a new checkout compiles slowly: ${String(error)}`,
		)
		return undefined
	} finally {
		try {
			if (scratch) NodeFS.rmSync(scratch, { force: true, recursive: true })
		} catch {
			// Held open for a moment, as Windows does.
		}
	}
}

function run(
	command: string,
	args: ReadonlyArray<string>,
	cwd: string,
	env: NodeJS.ProcessEnv,
): string {
	const { error, status, stderr, stdout } = NodeChildProcess.spawnSync(command, args, {
		cwd,
		encoding: 'utf8',
		env,
		windowsHide: true,
	})
	if (status !== 0) throw error ?? new Error(stderr)
	return stdout
}
