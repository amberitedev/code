import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { seedBuildOutput } from './seed.ts'

describe('seeding a build output', () => {
	it("starts a build output from another checkout's, never from a running one", async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const primary = NodePath.join(scratch, 'primary')
		const worktree = NodePath.join(scratch, 'worktree')
		// Ran Cargo last, but it failed before compiling anything.
		const broken = NodePath.join(scratch, 'broken')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', args, { cwd: primary })
		const output = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		const write = (file: string, content: string | Buffer = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		try {
			NodeFS.mkdirSync(primary)
			git('init', '-q')
			write(NodePath.join(primary, 'Cargo.toml'), '[workspace]\nmembers = ["engine"]\n')
			write(
				NodePath.join(primary, 'engine', 'Cargo.toml'),
				'[package]\nname = "engine"\nversion = "0.0.0"\nedition = "2024"\n',
			)
			write(NodePath.join(primary, 'engine', 'src', 'lib.rs'), 'lib')
			write(NodePath.join(primary, 'engine', 'src', 'edited.rs'), 'edited')
			write(NodePath.join(primary, 'assets', 'model.gltf'), 'model')
			git('add', '.')
			git('-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'a')
			git('worktree', 'add', '-q', worktree)
			git('worktree', 'add', '-q', broken)
			const built = new Date('2026-01-01T00:00:00Z')
			for (const file of ['lib.rs', 'edited.rs']) {
				NodeFS.utimesSync(NodePath.join(primary, 'engine', 'src', file), built, built)
			}
			NodeFS.utimesSync(NodePath.join(primary, 'assets', 'model.gltf'), built, built)
			write(NodePath.join(worktree, 'engine', 'src', 'edited.rs'), 'edited here')
			const source = NodePath.join(output(primary), 'debug')
			write(NodePath.join(source, 'deps', 'libtokio-1.rlib'), 'tokio')
			write(NodePath.join(source, '.fingerprint', 'engine-0123456789abcdef', 'lib-engine'))
			// Cargo's record of the files a crate read, naming files outside it in a deleted checkout.
			const depInfo = (...paths: ReadonlyArray<string>) => {
				const size = (length: number) => {
					const bytes = Buffer.alloc(4)
					bytes.writeUInt32LE(length)
					return bytes
				}
				const files = paths.flatMap((path) => [
					Buffer.from([0]),
					size(Buffer.byteLength(path)),
					Buffer.from(path),
					Buffer.from([0]),
				])
				return Buffer.concat([
					Buffer.from([1, 0, 0, 0, 0xff, 1]),
					size(paths.length),
					...files,
					size(0),
				])
			}
			const gone = NodePath.join(NodePath.parse(scratch).root, 'gone')
			const dep = NodePath.join('.fingerprint', 'engine-0123456789abcdef', 'dep-lib-engine')
			const read = (checkout: string) =>
				depInfo(
					'src/lib.rs',
					NodePath.join(checkout, 'Cargo.toml'),
					NodePath.join(checkout, 'assets', 'model.gltf'),
				)
			write(NodePath.join(source, dep), read(gone))
			const app = NodePath.join(source, 'build', 'app-0123456789abcdef', 'output')
			write(
				app,
				`cargo:rerun-if-changed=${NodePath.join(primary, 'icon.ico')}
`,
			)
			NodeFS.utimesSync(app, built, built)
			// tauri lists its permission files in JSON, here as a deleted checkout compiled them.
			const permissions = NodePath.join(source, 'build', 'tauri-0123456789abcdef', 'out', 'files')
			write(
				permissions,
				JSON.stringify([NodePath.join(gone, 'target', 'dev', 'debug', 'build', 'a.toml')]),
			)
			const started = NodePath.join(output(primary), 'cargo-started')
			write(started, 'run')
			const running = NodePath.join(output(primary), `cargo-running.${process.pid}.a`)
			write(running)
			const later = new Date(NodeFS.statSync(started).mtimeMs + 60_000)
			write(NodePath.join(output(broken), 'cargo-started'), 'run')
			NodeFS.utimesSync(NodePath.join(output(broken), 'cargo-started'), later, later)

			// With no source to copy, it starts empty, so a runner waiting on this one compiles too.
			await seedBuildOutput(worktree, output(worktree), 'test')
			expect(NodeFS.readdirSync(NodePath.join(output(worktree), 'debug'))).toEqual([])

			NodeFS.rmSync(NodePath.join(output(worktree), 'debug'), { recursive: true })
			NodeFS.rmSync(running)
			await seedBuildOutput(worktree, output(worktree), 'test')
			const seeded = NodePath.join(output(worktree), 'debug')
			expect(NodeFS.readFileSync(NodePath.join(seeded, 'deps', 'libtokio-1.rlib'), 'utf8')).toBe(
				'tokio',
			)
			expect(NodeFS.readdirSync(NodePath.join(seeded, '.fingerprint'))).toEqual([
				'engine-0123456789abcdef',
			])
			// What build scripts recorded about the source points here, as old as it was.
			const moved = NodePath.join(seeded, 'build', 'app-0123456789abcdef', 'output')
			expect(NodeFS.readFileSync(moved, 'utf8')).toContain(NodePath.join(worktree, 'icon.ico'))
			expect(NodeFS.statSync(moved).mtimeMs).toBe(built.getTime())
			expect(
				JSON.parse(
					NodeFS.readFileSync(
						NodePath.join(seeded, 'build', 'tauri-0123456789abcdef', 'out', 'files'),
						'utf8',
					),
				),
			).toEqual([NodePath.join(seeded, 'build', 'a.toml')])
			expect(NodeFS.readFileSync(NodePath.join(seeded, dep))).toEqual(read(worktree))
			// A file as the source has it keeps the source's time, so Cargo finds it built. An edited
			// one stays new, so it compiles.
			const time = (file: string) =>
				NodeFS.statSync(NodePath.join(worktree, 'engine', 'src', file)).mtimeMs
			expect(time('lib.rs')).toBe(built.getTime())
			expect(NodeFS.statSync(NodePath.join(worktree, 'assets', 'model.gltf')).mtimeMs).toBe(
				built.getTime(),
			)
			expect(time('edited.rs')).toBeGreaterThan(built.getTime())
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})
})
