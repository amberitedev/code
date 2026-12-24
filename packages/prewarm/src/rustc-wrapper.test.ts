import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { expect, it } from 'vite-plus/test'

import { runCargo } from './cargo.ts'
import { programFile } from './util.ts'

const toolchain = NodeFS.readFileSync(
	NodePath.join(import.meta.dirname, '..', '..', '..', 'rust-toolchain.toml'),
	'utf8',
)

// Nothing else fails when a new Rust version stops reusing the data: builds only get slow. Skipped
// where RUSTUP_TOOLCHAIN picks another Rust than ours, as CI's unit tests do; its Rust job runs it.
it.skipIf(process.env.RUSTUP_TOOLCHAIN)(
	"a new checkout's first edit reuses what another checkout compiled, and builds the edit",
	async () => {
		const scratch = NodeFS.realpathSync.native(
			NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-')),
		)
		const primary = NodePath.join(scratch, 'primary')
		const worktree = NodePath.join(scratch, 'worktree')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', args, { cwd: primary })
		const write = (file: string, content: string) => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		const targetDir = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		// CI builds without the wrapper.
		const { CI: _, RUSTC_WRAPPER: __, ...inherited } = process.env
		// Its own, as every other Cargo on this computer can hold the shared one's lock.
		const env = { ...inherited, CARGO_HOME: NodePath.join(scratch, 'cargo') }
		const build = (checkout: string) =>
			runCargo(
				{ env, label: 'test' },
				{ cwd: checkout, env: {}, targetDir: targetDir(checkout) },
				new Set(),
				['build', '--offline'],
			)
		/** The object files of the last compile, whose session's name starts with when it was. */
		const objects = (checkout: string) => {
			const incremental = NodePath.join(targetDir(checkout), 'debug', 'incremental')
			const session = NodeFS.globSync('engine-*/s-*', { cwd: incremental })
				.filter((path) => !path.endsWith('.lock'))
				.sort((left, right) => (NodePath.basename(left) < NodePath.basename(right) ? 1 : -1))[0]!
			return NodeFS.globSync('*.o', { cwd: NodePath.join(incremental, session) }).map((file) =>
				NodePath.join(incremental, session, file),
			)
		}
		try {
			NodeFS.mkdirSync(primary)
			git('init', '-q')
			const channel = /^channel = .*$/m.exec(toolchain)?.[0]
			write(
				NodePath.join(primary, 'rust-toolchain.toml'),
				`[toolchain]\n${channel}\nprofile = "minimal"\n`,
			)
			write(NodePath.join(primary, '.gitignore'), 'target\n')
			write(
				NodePath.join(primary, 'Cargo.toml'),
				'[workspace]\nmembers = ["engine"]\nresolver = "3"\n',
			)
			write(
				NodePath.join(primary, 'engine', 'Cargo.toml'),
				'[package]\nname = "engine"\nversion = "0.0.0"\nedition = "2024"\n',
			)
			const modules = ['a', 'b', 'c', 'd']
			for (const name of modules) {
				write(
					NodePath.join(primary, 'engine', 'src', `${name}.rs`),
					`#[inline(never)]\npub fn value() -> String {\n    format!("${name}")\n}\n`,
				)
			}
			write(
				NodePath.join(primary, 'engine', 'src', 'main.rs'),
				`${modules.map((name) => `mod ${name};`).join('\n')}\nfn main() {\n    println!("{}", [${modules.map((name) => `${name}::value()`).join(', ')}].concat());\n}\n`,
			)
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], {
				cwd: primary,
				env,
			})
			git('add', '.')
			git('-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'a')
			expect(await build(primary)).toBe(true)
			// rustc carries an object file it reuses over with its time.
			const compiled = new Date('2026-01-01T00:00:00Z')
			for (const file of objects(primary)) NodeFS.utimesSync(file, compiled, compiled)

			git('worktree', 'add', '-q', worktree)
			const edited = NodePath.join(worktree, 'engine', 'src', 'a.rs')
			NodeFS.writeFileSync(edited, NodeFS.readFileSync(edited, 'utf8').replace('"a"', '"edited "'))
			expect(await build(worktree)).toBe(true)

			const program = NodePath.join(targetDir(worktree), 'debug', programFile('engine'))
			expect(NodeChildProcess.execFileSync(program, { encoding: 'utf8' }).trim()).toBe('edited bcd')
			const reused = objects(worktree).filter(
				(file) => NodeFS.statSync(file).mtimeMs === compiled.getTime(),
			)
			expect(reused.length).toBeGreaterThan(0)
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	},
)
