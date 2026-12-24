import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { importedPackages } from './crates.ts'
import { ensureProgram, programKey, programsBuild, testBuild } from './programs.ts'

describe('test builds', () => {
	const paths = { primary: process.cwd(), worktree: process.cwd() }

	it('tests several crates in one Cargo run', () => {
		const { cargoArgs } = testBuild(paths, {}, ['engine', 'shared'])
		expect(cargoArgs.filter((arg) => arg === '--lib')).toHaveLength(1)
		expect(cargoArgs).toEqual(
			expect.arrayContaining(['--package', 'engine', '--package', 'shared']),
		)
	})

	it('tests with the features the programs compile with, so no crate compiles twice', () => {
		const features = (args: ReadonlyArray<string>) =>
			args.flatMap((arg, index) => (args[index - 1] === '--features' ? [arg] : []))
		const { cargoArgs } = testBuild(paths, {}, ['engine', 'copal'])
		expect(features(cargoArgs)).toEqual([])
	})
})

describe('the build of the App and Core', () => {
	const paths = { primary: process.cwd(), worktree: process.cwd() }

	it('reads every crate they compile, and the settings the engine compiles in', () => {
		const { env, inputs } = programsBuild(paths, { MODRINTH_API_URL: 'https://api.example/v2/' })
		expect(inputs).toEqual(
			expect.arrayContaining([
				'apps/desktop',
				'apps/core',
				'apps/app/package.json',
				'Cargo.lock',
				'packages/engine',
				// Core compiles this crate from outside its own folder.
				'packages/minecraft-meta-manifest',
			]),
		)
		expect(env).toMatchObject({ MODRINTH_API_URL: 'https://api.example/v2/' })
	})
})

describe('program keys', () => {
	const build = {
		cargoArgs: ['build'],
		cwd: process.cwd(),
		env: {},
		inputs: ['packages/prewarm/src/programs.ts'],
		programs: ['program'],
		targetDir: `${process.cwd()}/target`,
	}

	it('keys a program by its inputs, not by where it is built', () => {
		const key = programKey(process.cwd(), build)
		const elsewhere = { ...build, cwd: '/elsewhere', targetDir: '/elsewhere/target' }
		expect(programKey(process.cwd(), elsewhere)).toBe(key)
		expect(
			programKey(process.cwd(), { ...build, inputs: ['packages/prewarm/src/programs.test.ts'] }),
		).not.toBe(key)
		expect(programKey(process.cwd(), { ...build, env: { TAURI_CONFIG: '{}' } })).not.toBe(key)
		expect(programKey(process.cwd(), { ...build, cargoArgs: ['build', '--release'] })).not.toBe(key)
	})

	it('keys a program by the files in its submodule and the TypeScript it imports', () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const library = NodePath.join(scratch, 'rsfx')
		const app = NodePath.join(scratch, 'app')
		const git = (cwd: string, ...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync(
				'git',
				['-c', 'user.name=a', '-c', 'user.email=a@a', '-c', 'protocol.file.allow=always', ...args],
				{ cwd, stdio: 'pipe' },
			)
		const write = (file: string, content: string) => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		try {
			write(NodePath.join(library, 'src', 'lib.rs'), 'library')
			git(scratch, 'init', '-q', library)
			git(library, 'add', '.')
			git(library, 'commit', '-q', '-m', 'a')
			write(
				NodePath.join(app, 'crate', 'src', 'main.rs'),
				'import!({ Todo } from "@acme/contracts/todos");',
			)
			write(NodePath.join(app, 'contracts', 'package.json'), '{ "name": "@acme/contracts" }')
			write(NodePath.join(app, 'contracts', 'todos.ts'), 'todos')
			git(scratch, 'init', '-q', app)
			git(app, 'submodule', 'add', '-q', library, 'vendor/rsfx')
			git(app, 'add', '.')
			git(app, 'commit', '-q', '-m', 'a')

			expect(importedPackages(app, ['crate'])).toEqual(['contracts'])
			const inputs = ['crate', 'vendor/rsfx', ...importedPackages(app, ['crate'])]
			const key = programKey(app, { ...build, inputs })
			const checkoutKey = programKey(app, { ...build, inputs: ['.'] })
			write(NodePath.join(app, 'vendor', 'rsfx', 'src', 'lib.rs'), 'library edited')
			expect(programKey(app, { ...build, inputs })).not.toBe(key)
			expect(programKey(app, { ...build, inputs: ['.'] })).not.toBe(checkoutKey)
			write(NodePath.join(app, 'vendor', 'rsfx', 'src', 'lib.rs'), 'library')
			expect(programKey(app, { ...build, inputs })).toBe(key)
			write(NodePath.join(app, 'contracts', 'todos.ts'), 'todos edited')
			expect(programKey(app, { ...build, inputs })).not.toBe(key)
		} finally {
			NodeFS.rmSync(scratch, { recursive: true, force: true })
		}
	})
})

describe('the program cache', () => {
	it("keeps main's programs however many builds follow", async () => {
		const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'prewarm-'))
		const app = NodePath.join(scratch, 'app')
		const cacheDir = NodePath.join(scratch, 'dev-bin')
		const git = (...args: ReadonlyArray<string>) =>
			NodeChildProcess.execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', ...args], {
				cwd: app,
				stdio: 'pipe',
			})
		const write = (file: string, content = '') => {
			NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
			NodeFS.writeFileSync(file, content)
		}
		try {
			write(NodePath.join(app, 'crate', 'src', 'main.rs'), 'main')
			git('init', '-q')
			git('add', '.')
			git('commit', '-q', '-m', 'a')
			git('update-ref', 'refs/remotes/origin/main', 'HEAD')
			const build = {
				cacheDir,
				cargoArgs: ['build'],
				cwd: app,
				env: {},
				inputs: ['crate'],
				programs: ['program'],
				targetDir: NodePath.join(app, 'target'),
			}
			const main = programKey(app, build)
			expect(programKey(app, build, 'origin/main')).toBe(main)
			write(NodePath.join(app, 'crate', 'src', 'main.rs'), 'main edited')
			const key = programKey(app, build)
			// `main`'s is the oldest, behind more builds than the cache keeps.
			const others = ['a', 'b', 'c', 'd', 'e', 'f']
			for (const [index, entry] of [main, ...others, key].entries()) {
				write(NodePath.join(cacheDir, entry, 'program'))
				const at = new Date(Date.UTC(2026, 0, 1, 0, index))
				NodeFS.utimesSync(NodePath.join(cacheDir, entry), at, at)
			}

			await ensureProgram(
				app,
				{ env: {}, label: 'test', local: true },
				build,
				new Set(),
				() => false,
			)
			expect(NodeFS.readdirSync(cacheDir).sort()).toEqual([main, key, ...others.slice(1)].sort())
		} finally {
			NodeFS.rmSync(scratch, { recursive: true, force: true })
		}
	})
})
