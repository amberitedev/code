import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { cargoRunning, dropOtherRust, seedBuildOutput } from './seed.ts'

/** What Cargo leaves in `deps` for the App and the Core. */
const programs = ['amberite_app', 'core_cli'].map((name) =>
	process.platform === 'win32' ? `${name}.exe` : `${name}-0123456789abcdef`,
)

/** A `stopped` that calls `act` after some waits: it is asked for the lock, then around each wait. */
function afterWaits(waits: number, act: () => boolean): () => boolean {
	let checks = 0
	return () => ++checks >= waits + 2 && act()
}

describe('seeding a build output', () => {
	it("starts a build output from another checkout's, once Cargo finished there", async () => {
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
			// Committed, as the repository's is, so reading the crates writes none.
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: primary })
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
			write(NodePath.join(source, 'deps', 'libtokio-1.rlib'), 'half written')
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
			// Data of earlier compiles, the last finished one, and one still running.
			for (const at of [1, 2, 3, 4, 5, 6, 7]) {
				const crate = NodePath.join(source, 'incremental', `engine-${at}`)
				write(NodePath.join(crate, `s-h${at}-aa-old`, 'a.o'))
				write(NodePath.join(crate, `s-i${at}-aa-new`, 'a.o'))
				write(NodePath.join(crate, `s-j${at}-aa-working`, 'a.o'))
			}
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
			write(NodePath.join(output(primary), 'rustc-wrapper-0123456789ab.exe'), 'wrapper')
			const started = NodePath.join(output(primary), 'cargo-started')
			write(started, 'run')
			const later = new Date(NodeFS.statSync(started).mtimeMs + 60_000)
			write(NodePath.join(output(broken), 'cargo-started'), 'run')
			NodeFS.utimesSync(NodePath.join(output(broken), 'cargo-started'), later, later)

			// With no source to copy, it starts empty, so a runner waiting on this one compiles too.
			await seedBuildOutput(worktree, output(worktree), 'test', 'another Rust')
			expect(NodeFS.readdirSync(NodePath.join(output(worktree), 'debug'))).toEqual([])

			NodeFS.rmSync(NodePath.join(output(worktree), 'debug'), { recursive: true })
			const running = NodePath.join(output(primary), `cargo-running.${process.pid}.a`)
			write(running)
			// Stopped while it waited, so nothing keeps the next run from copying.
			await seedBuildOutput(
				worktree,
				output(worktree),
				'test',
				undefined,
				afterWaits(1, () => true),
			)
			expect(NodeFS.existsSync(NodePath.join(output(worktree), 'debug'))).toBe(false)
			const finish = () => {
				write(NodePath.join(source, 'deps', 'libtokio-1.rlib'), 'tokio')
				NodeFS.rmSync(running, { force: true })
				return false
			}
			await seedBuildOutput(worktree, output(worktree), 'test', undefined, afterWaits(1, finish))
			const seeded = NodePath.join(output(worktree), 'debug')
			expect(NodeFS.readFileSync(NodePath.join(seeded, 'deps', 'libtokio-1.rlib'), 'utf8')).toBe(
				'tokio',
			)
			expect(NodeFS.readdirSync(NodePath.join(seeded, '.fingerprint'))).toEqual([
				'engine-0123456789abcdef',
			])
			expect(
				NodeFS.existsSync(NodePath.join(output(worktree), 'rustc-wrapper-0123456789ab.exe')),
			).toBe(true)
			// The newest finished compile of the crate's six newest folders, with the lock file rustc
			// needs to keep it.
			const incremental = NodePath.join(seeded, 'incremental')
			expect(NodeFS.readdirSync(incremental)).toEqual(
				[2, 3, 4, 5, 6, 7].map((at) => `engine-${at}`),
			)
			expect(NodeFS.readdirSync(NodePath.join(incremental, 'engine-7')).sort()).toEqual([
				's-i7-aa-new',
				's-i7-aa.lock',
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
	it('starts from the checkout that built the programs and leaves the fewest crates to compile', async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const primary = NodePath.join(scratch, 'primary')
		const worktree = NodePath.join(scratch, 'worktree')
		// Two of the App's files edited: more files differ, but only the App compiles.
		const near = NodePath.join(scratch, 'near')
		// With the engine edited, so the engine and the App above it compile.
		const far = NodePath.join(scratch, 'far')
		// Ran Cargo last with every file the same, but only a crate's tests: what the programs alone
		// use never compiled there.
		const tested = NodePath.join(scratch, 'tested')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', args, { cwd: primary })
		const output = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		const write = (file: string, content = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		try {
			NodeFS.mkdirSync(primary)
			git('init', '-q')
			write(NodePath.join(primary, 'Cargo.toml'), '[workspace]\nmembers = ["engine", "app"]\n')
			const manifest = (name: string) =>
				`[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n`
			write(NodePath.join(primary, 'engine', 'Cargo.toml'), manifest('engine'))
			write(NodePath.join(primary, 'engine', 'src', 'lib.rs'), 'lib')
			write(
				NodePath.join(primary, 'app', 'Cargo.toml'),
				`${manifest('app')}\n[dependencies]\nengine = { path = "../engine" }\n`,
			)
			write(NodePath.join(primary, 'app', 'src', 'main.rs'), 'main')
			// Committed, as the repository's is, so reading the crates writes none.
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: primary })
			git('add', '.')
			git('-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'a')
			for (const checkout of [worktree, near, far, tested]) git('worktree', 'add', '-q', checkout)
			write(NodePath.join(far, 'engine', 'src', 'lib.rs'), 'lib edited')
			write(NodePath.join(near, 'app', 'src', 'main.rs'), 'main edited')
			NodeFS.appendFileSync(NodePath.join(near, 'app', 'Cargo.toml'), '# edited\n')
			const built = new Date('2026-01-01T00:00:00Z')
			const files = [
				'Cargo.toml',
				'Cargo.lock',
				'engine/Cargo.toml',
				'engine/src/lib.rs',
				'app/Cargo.toml',
				'app/src/main.rs',
			]
			for (const [checkout, ranAt] of [
				[near, new Date('2026-01-02T00:00:00Z')],
				[far, new Date('2026-01-03T00:00:00Z')],
				[tested, new Date('2026-01-04T00:00:00Z')],
			] as const) {
				for (const file of files) NodeFS.utimesSync(NodePath.join(checkout, file), built, built)
				const debug = NodePath.join(output(checkout), 'debug')
				write(NodePath.join(debug, 'deps', 'from'), NodePath.basename(checkout))
				if (checkout !== tested) {
					for (const program of programs) write(NodePath.join(debug, 'deps', program))
				}
				write(NodePath.join(debug, '.fingerprint', 'engine-0123456789abcdef', 'lib-engine'))
				const started = NodePath.join(output(checkout), 'cargo-started')
				write(started, 'run')
				NodeFS.utimesSync(started, ranAt, ranAt)
			}

			await seedBuildOutput(worktree, output(worktree), 'test')
			expect(
				NodeFS.readFileSync(NodePath.join(output(worktree), 'debug', 'deps', 'from'), 'utf8'),
			).toBe('near')

			// Still the closest while it compiles: what `tested` lacks costs more than the wait.
			// A runner that gives up at once still waits once, and is asked once more after it.
			NodeFS.rmSync(NodePath.join(output(worktree), 'debug'), { recursive: true })
			NodeFS.rmSync(output(far), { recursive: true })
			const running = NodePath.join(output(near), `cargo-running.${process.pid}.a`)
			write(running)
			const finish = () => {
				NodeFS.rmSync(running, { force: true })
				return false
			}
			await seedBuildOutput(worktree, output(worktree), 'test', undefined, afterWaits(3, finish))
			expect(
				NodeFS.readFileSync(NodePath.join(output(worktree), 'debug', 'deps', 'from'), 'utf8'),
			).toBe('near')
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})
	it("starts a big branch's checkout from that branch's, not from newer builds near main", async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const primary = NodePath.join(scratch, 'primary')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', args, { cwd: primary, stdio: 'ignore' })
		const commit = () => {
			git('add', '.')
			git('-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'a')
		}
		const output = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		const write = (file: string, content = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		const ran = (checkout: string, day: number) => {
			const debug = NodePath.join(output(checkout), 'debug')
			write(NodePath.join(debug, 'deps', 'from'), NodePath.basename(checkout))
			write(NodePath.join(debug, '.fingerprint', 'engine-0123456789abcdef', 'lib-engine'))
			for (const program of programs) write(NodePath.join(debug, 'deps', program))
			const started = NodePath.join(output(checkout), 'cargo-started')
			write(started, 'run\nnew Rust')
			// After every file here was written, so none counts as changed since.
			const at = new Date(Date.UTC(2100, 0, day + 1))
			NodeFS.utimesSync(started, at, at)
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
			// Committed, as the repository's is, so reading the crates writes none.
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: primary })
			commit()
			const nearMain = Array.from({ length: 8 }, (_, at) => NodePath.join(scratch, `main-${at}`))
			for (const checkout of nearMain) git('worktree', 'add', '-q', '--detach', checkout)
			git('checkout', '-q', '-b', 'big')
			write(NodePath.join(primary, 'engine', 'src', 'lib.rs'), 'rewritten')
			commit()
			const worktree = NodePath.join(scratch, 'worktree')
			git('worktree', 'add', '-q', '--detach', worktree)
			ran(primary, 1)
			for (const [at, checkout] of nearMain.entries()) ran(checkout, 2 + at)
			// Compiled by the Rust before, which left nothing this one reuses.
			ran(worktree, 0)
			write(NodePath.join(output(worktree), 'cargo-started'), 'run\nold Rust')

			dropOtherRust(output(worktree), 'test', 'new Rust')
			// A file outside every crate differs from all of them, and the closest is compiling.
			NodeFS.appendFileSync(NodePath.join(worktree, 'Cargo.toml'), '# edited\n')
			const running = NodePath.join(output(primary), `cargo-running.${process.pid}.a`)
			write(running)
			const finish = () => {
				NodeFS.rmSync(running, { force: true })
				return false
			}
			await seedBuildOutput(worktree, output(worktree), 'test', 'new Rust', afterWaits(1, finish))
			const from = NodePath.join(output(worktree), 'debug', 'deps', 'from')
			expect(NodeFS.readFileSync(from, 'utf8')).toBe('primary')
			// Compiled by this Rust, so it stays.
			write(NodePath.join(output(worktree), 'cargo-started'), 'run\nnew Rust')
			dropOtherRust(output(worktree), 'test', 'new Rust')
			expect(NodeFS.existsSync(from)).toBe(true)
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})
	it("brings rsfx's cache, and gives files build scripts watch the source's times", async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const primary = NodePath.join(scratch, 'primary')
		const worktree = NodePath.join(scratch, 'worktree')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', args, { cwd: primary })
		const output = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		const write = (file: string, content = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		try {
			NodeFS.mkdirSync(primary)
			git('init', '-q')
			write(NodePath.join(primary, 'Cargo.toml'), '[workspace]\nmembers = ["rsfx"]\n')
			write(
				NodePath.join(primary, 'rsfx', 'Cargo.toml'),
				'[package]\nname = "rsfx"\nversion = "0.0.0"\nedition = "2024"\n',
			)
			write(NodePath.join(primary, 'rsfx', 'src', 'lib.rs'), 'lib')
			write(NodePath.join(primary, 'contracts', 'same.ts'), 'same')
			write(NodePath.join(primary, 'contracts', 'edited.ts'), 'edited')
			write(NodePath.join(primary, '.gitignore'), '.rsfx\n')
			// Committed, as the repository's is, so reading the crates writes none.
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: primary })
			git('add', '.')
			git('-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'a')
			git('worktree', 'add', '-q', worktree)
			// What an install generates in each checkout, untracked.
			for (const checkout of [primary, worktree]) {
				write(NodePath.join(checkout, 'contracts', '.rsfx', 'generated.ts'), 'generated')
			}
			write(NodePath.join(worktree, 'contracts', 'edited.ts'), 'edited here')
			const built = new Date('2026-01-01T00:00:00Z')
			const watched = ['same.ts', 'edited.ts', '.rsfx/generated.ts']
			for (const file of watched) {
				NodeFS.utimesSync(NodePath.join(primary, 'contracts', file), built, built)
			}
			// A checkout older than the source's build: its differing contract must still look new.
			const older = new Date('2025-01-01T00:00:00Z')
			NodeFS.utimesSync(NodePath.join(worktree, 'contracts', 'edited.ts'), older, older)
			const debug = NodePath.join(output(primary), 'debug')
			write(NodePath.join(debug, '.fingerprint', 'rsfx-0123456789abcdef', 'lib-rsfx'))
			write(
				NodePath.join(debug, 'build', 'rsfx-0123456789abcdef', 'output'),
				watched.map((file) => `cargo:rerun-if-changed=../contracts/${file}\n`).join(''),
			)
			const requests = NodePath.join(output(primary), 'rsfx', 'requests')
			write(requests, `${NodePath.join(primary, 'rsfx')}\t@acme/contracts\trsfx\n`)
			NodeFS.utimesSync(requests, built, built)
			write(NodePath.join(output(primary), 'cargo-started'), 'run')

			await seedBuildOutput(worktree, output(worktree), 'test')
			const copied = NodePath.join(output(worktree), 'rsfx', 'requests')
			expect(NodeFS.readFileSync(copied, 'utf8')).toBe(
				`${NodePath.join(worktree, 'rsfx')}\t@acme/contracts\trsfx\n`,
			)
			expect(NodeFS.statSync(copied).mtimeMs).toBe(built.getTime())
			const time = (file: string) =>
				NodeFS.statSync(NodePath.join(worktree, 'contracts', file)).mtimeMs
			expect(time('same.ts')).toBe(built.getTime())
			expect(time('.rsfx/generated.ts')).toBe(built.getTime())
			expect(time('edited.ts')).toBeGreaterThan(built.getTime())
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})
	it("gives a submodule crate's unchanged files the source's times", async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const library = NodePath.join(scratch, 'library')
		const primary = NodePath.join(scratch, 'primary')
		const worktree = NodePath.join(scratch, 'worktree')
		const git = (cwd: string, ...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync(
				'git',
				['-c', 'protocol.file.allow=always', '-c', 'user.name=a', '-c', 'user.email=a@a', ...args],
				{ cwd, stdio: 'ignore' },
			)
		const output = (checkout: string) => NodePath.join(checkout, 'target', 'dev')
		const write = (file: string, content = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		const manifest = (name: string) =>
			`[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n`
		try {
			NodeFS.mkdirSync(library)
			git(library, 'init', '-q')
			write(NodePath.join(library, 'Cargo.toml'), '[workspace]\nmembers = ["rsfx"]\n')
			write(NodePath.join(library, 'rsfx', 'Cargo.toml'), manifest('rsfx'))
			write(NodePath.join(library, 'rsfx', 'src', 'lib.rs'), 'lib')
			write(NodePath.join(library, 'rsfx', 'src', 'edited.rs'), 'edited')
			git(library, 'add', '.')
			git(library, 'commit', '-q', '-m', 'a')
			NodeFS.mkdirSync(primary)
			git(primary, 'init', '-q')
			git(primary, 'submodule', 'add', '-q', library, 'library')
			write(
				NodePath.join(primary, 'Cargo.toml'),
				'[workspace]\nmembers = ["engine"]\nexclude = ["library"]\n',
			)
			write(
				NodePath.join(primary, 'engine', 'Cargo.toml'),
				`${manifest('engine')}\n[dependencies]\nrsfx = { path = "../library/rsfx" }\n`,
			)
			write(NodePath.join(primary, 'engine', 'src', 'lib.rs'), 'lib')
			// Committed, as the repository's is, so reading the crates writes none.
			NodeChildProcess.execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: primary })
			git(primary, 'add', '.')
			git(primary, 'commit', '-q', '-m', 'a')
			git(primary, 'worktree', 'add', '-q', worktree)
			git(worktree, 'submodule', 'update', '-q', '--init')
			const built = new Date('2026-01-01T00:00:00Z')
			for (const file of ['lib.rs', 'edited.rs']) {
				NodeFS.utimesSync(NodePath.join(primary, 'library', 'rsfx', 'src', file), built, built)
			}
			write(NodePath.join(worktree, 'library', 'rsfx', 'src', 'edited.rs'), 'edited here')
			const debug = NodePath.join(output(primary), 'debug')
			write(NodePath.join(debug, '.fingerprint', 'rsfx-0123456789abcdef', 'lib-rsfx'))
			write(NodePath.join(output(primary), 'cargo-started'), 'run')

			await seedBuildOutput(worktree, output(worktree), 'test')
			const time = (file: string) =>
				NodeFS.statSync(NodePath.join(worktree, 'library', 'rsfx', 'src', file)).mtimeMs
			expect(time('lib.rs')).toBe(built.getTime())
			expect(time('edited.rs')).toBeGreaterThan(built.getTime())
		} finally {
			NodeFS.rmSync(scratch, { force: true, recursive: true })
		}
	})
})

describe('Cargo run markers', () => {
	it('counts a live Cargo run and removes what killed runners left', () => {
		const output = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		// A process that has ended, whose ID nothing reuses this soon.
		const { pid: dead } = NodeChildProcess.spawnSync(process.execPath, ['-e', ''])
		try {
			const live = `cargo-running.${process.pid}.a`
			NodeFS.writeFileSync(NodePath.join(output, live), '')
			NodeFS.writeFileSync(NodePath.join(output, `cargo-running.${dead}.b`), '')
			NodeFS.mkdirSync(NodePath.join(output, `seeding.${dead}.c`, 'deps'), { recursive: true })
			NodeFS.writeFileSync(NodePath.join(output, 'cargo-started'), 'run')

			expect(cargoRunning(output)).toBe(true)
			expect(NodeFS.readdirSync(output).sort()).toEqual([live, 'cargo-started'])
			NodeFS.rmSync(NodePath.join(output, live))
			expect(cargoRunning(output)).toBe(false)
		} finally {
			NodeFS.rmSync(output, { force: true, recursive: true })
		}
	})
})
