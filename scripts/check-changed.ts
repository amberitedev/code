#!/usr/bin/env node

// CI's fast checks for this branch's changes, so they fail here instead of after a push:
// lint, typos and TOML on the changed files, knip, typecheck and tests of the affected packages,
// and for Rust, `cargo fmt`, the test rules, a build through the dev runner (the same compile
// check a start does, sharing its build folder), then Clippy and the tests of every workspace
// crate with a changed file, also through the runner and in that folder.
//
//   vp run check:changed          compare against the merge base with origin/main
//   vp run check:changed <ref>    compare against the merge base with <ref>
//
// Uncommitted and untracked files count. CI still runs the full suites. A vp step that passed on
// this exact checkout is not run again; the Rust build and tests keep their own record by inputs.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { importedPackages, submodules } from './dev-runner.ts'

const root = git(['rev-parse', '--show-toplevel'])
const base = git(['merge-base', 'HEAD', process.argv[2] ?? 'origin/main'])
// Deletions still decide which packages and builds run; only checks that read files skip them.
const touched = [
	...new Set([
		...git(['diff', '--name-only', '-z', base]).split('\0'),
		...git(['ls-files', '-o', '--exclude-standard', '-z']).split('\0'),
	]),
].filter(Boolean)
const changed = touched.filter((file) => NodeFS.existsSync(NodePath.join(root, file)))

const under = (...folders: ReadonlyArray<string>) =>
	touched.some((file) => folders.some((folder) => file.startsWith(`${folder}/`)))
const matching = (pattern: RegExp) => changed.filter((file) => pattern.test(file))

// The packages CI typechecks and tests (ci.yml, js job), their folder, and what reaches each.
const PACKAGES = [
	{
		name: '@amberite/backend',
		folder: 'apps/backend',
		test: true,
		reachedBy: ['apps/backend', 'packages/contracts', 'packages/shared'],
	},
	{
		name: '@amberite/shared',
		folder: 'packages/shared',
		test: false,
		reachedBy: ['packages/shared', 'packages/contracts'],
	},
	// Its typecheck holds the hand-written schemas to the types generated from Rust.
	{
		name: '@amberite/contracts',
		folder: 'packages/contracts',
		test: false,
		reachedBy: ['packages/contracts'],
	},
	{
		name: '@modrinth/api-client',
		folder: 'packages/api-client',
		test: false,
		reachedBy: ['packages/api-client', 'packages/contracts'],
	},
	// A fixture helper calls the generated endpoints, so a changed contract shows up here.
	{
		name: '@amberite/fixtures',
		folder: 'packages/fixtures',
		test: false,
		reachedBy: ['packages/fixtures', 'packages/contracts'],
	},
	{
		name: '@modrinth/ui',
		folder: 'packages/ui',
		test: false,
		reachedBy: [
			'packages/ui',
			'packages/api-client',
			'packages/assets',
			'packages/contracts',
			'packages/utils',
		],
	},
	{
		name: '@modrinth/app-frontend',
		folder: 'apps/app-frontend',
		test: false,
		reachedBy: [
			'apps/app-frontend',
			'packages/ui',
			'packages/api-client',
			'packages/assets',
			'packages/contracts',
			'packages/utils',
		],
	},
	{
		name: '@amberite/effect-ui',
		folder: 'packages/effect-ui',
		test: false,
		reachedBy: ['packages/effect-ui', 'packages/assets', 'packages/contracts'],
	},
	{
		name: '@amberite/client-runtime',
		folder: 'packages/client-runtime',
		test: false,
		reachedBy: ['packages/client-runtime', 'packages/api-client', 'packages/contracts'],
	},
	{
		name: '@amberite/app-ui',
		folder: 'apps/app-ui',
		test: false,
		// It reads the old App's and `packages/ui`'s translations.
		reachedBy: [
			'apps/app-ui',
			'packages/effect-ui',
			'packages/assets',
			'packages/contracts',
			'apps/app-frontend/src/locales',
			'packages/ui/src/locales',
		],
	},
] as const

// The old Vue App and its UI kit fail typecheck against the new engine contract; deleted when the port finishes.
const RETIRED = new Set(['@modrinth/ui', '@modrinth/app-frontend'])

type Step = {
	readonly name: string
	readonly command: string
	readonly args: ReadonlyArray<string>
	/** Added after `args`, over as many runs as it takes to keep each command line short. */
	readonly files?: ReadonlyArray<string>
	/** TypeScript's incremental state, which it reads and writes as `--tsBuildInfoFile`. */
	readonly buildInfo?: string
}
const steps: Step[] = []
const skipped: string[] = []
const failed: string[] = []

const scripts = matching(/\.(?:[cm]?[jt]s|vue)$/)
if (scripts.length > 0) {
	steps.push({ name: 'lint', command: 'vp', args: ['lint', '--deny-warnings'], files: scripts })
}
const appViews = matching(/^apps\/app-frontend\/src\/.*\.vue$/)
if (appViews.length > 0) {
	steps.push({
		name: 'custom ui',
		command: 'node',
		args: ['scripts/check-custom-ui.ts', base],
		files: appViews,
	})
}
// Any code or manifest change can leave a file, export or dependency unused, so knip reads it all.
if (
	touched.some((file) => /\.(?:[cm]?[jt]s|vue)$|(?:^|\/)package\.json$|^knip\.jsonc$/.test(file))
) {
	steps.push({ name: 'knip', command: 'vp', args: ['run', 'knip'] })
}
// Excluded files stay excluded when named, as in CI's run over the whole repo.
if (onPath('typos')) {
	steps.push({ name: 'typos', command: 'typos', args: ['--force-exclude'], files: changed })
} else skipped.push('typos (not installed)')
const toml = matching(/\.toml$/)
if (toml.length > 0) {
	if (onPath('tombi')) {
		steps.push({ name: 'tombi lint', command: 'tombi', args: ['lint'], files: toml })
		steps.push({ name: 'tombi fmt', command: 'tombi', args: ['fmt', '--check'], files: toml })
	} else skipped.push('tombi (not installed)')
}
for (const pack of PACKAGES) {
	if (!under(...pack.reachedBy)) continue
	if (RETIRED.has(pack.name)) continue
	steps.push({
		name: `typecheck ${pack.name}`,
		command: 'vp',
		args: ['run', '--filter', pack.name, 'typecheck'],
		// Where the package's typecheck script keeps it.
		buildInfo: `${pack.folder}/node_modules/.cache/typecheck.tsbuildinfo`,
	})
	if (pack.test) {
		steps.push({
			name: `test ${pack.name}`,
			command: 'vp',
			args: ['run', '--filter', pack.name, 'test'],
		})
	}
}
const contractTests = NodeFS.readdirSync(NodePath.join(root, 'packages/contracts/src'), {
	recursive: true,
	encoding: 'utf8',
})
	// Live tests check outside services, not our change; `test:live` runs them.
	.filter((file) => file.endsWith('.test.ts') && !file.endsWith('.live.test.ts'))
	.map((file) => `packages/contracts/src/${file.replaceAll('\\', '/')}`)
// Both languages' tests of a shared rule read its cases file, so a changed case runs them.
const sharedTests = NodeFS.readdirSync(NodePath.join(root, 'packages/shared/src'))
	.filter((file) => file.endsWith('.test.ts'))
	.map((file) => `packages/shared/src/${file}`)
// The root test run (vite.config.ts) covers scripts/, the unit tests of api-client, contracts, fixtures, shared,
// ui, effect-ui, client-runtime and app-ui, and the App frontend's unit and browser tests. A test sits beside the file it covers.
const unitTests = changed.flatMap((file) => {
	// A contract test checks every RPC, such as the host-path guard, so any contract change runs them all.
	if (/^packages\/contracts\/src\/.+\.ts$/.test(file)) return contractTests
	if (file.startsWith('packages/shared/cases/')) return sharedTests
	if (
		!/^(?:scripts|apps\/app-(?:frontend|ui)\/src|packages\/(?:api-client|client-runtime|effect-ui|fixtures|shared|ui)\/src)\/.+\.(?:ts|vue)$/.test(
			file,
		)
	)
		return []
	const stem = file.replace(/(?:\.browser)?(?:\.test)?\.(?:ts|vue)$/, '')
	return [`${stem}.test.ts`, `${stem}.browser.test.ts`].filter((test) =>
		NodeFS.existsSync(NodePath.join(root, test)),
	)
})
if (unitTests.length > 0) {
	steps.push({ name: 'unit tests', command: 'vp', args: ['test', 'run', ...new Set(unitTests)] })
}
const rust = matching(/\.rs$/)
if (rust.length > 0) {
	steps.push({ name: 'rustfmt', command: 'rustfmt', args: ['--check'], files: rust })
	steps.push({
		name: 'rust test rules',
		command: 'node',
		args: ['scripts/check-rust-tests.ts'],
		files: rust,
	})
}
const linted: string[] = []
const rustTests: string[] = []
const crates = under('apps', 'packages') ? workspaceCrates() : []
if (crates === 'no cargo') skipped.push('rust tests (cargo is not installed)')
else if (crates === 'failed') failed.push('rust tests (cargo metadata failed)')
else {
	// The crates CI leaves out of the workspace tests (ci.yml, rust job).
	const untested = new Set(['toasty'])
	const changedCrates = crates.filter((crate) => under(crate.folder)).map((crate) => crate.name)
	const tested = changedCrates.filter((crate) => !untested.has(crate))
	if (changedCrates.includes('amberite-app')) {
		// Tauri only checks that the frontend build folder exists, as in CI.
		NodeFS.mkdirSync(NodePath.join(root, 'apps', 'app-ui', 'dist'), { recursive: true })
	}
	linted.push(...changedCrates)
	rustTests.push(...tested)
}
// Rust also compiles rsfx, a submodule that shows as one path, and the TypeScript packages it
// imports.
const rustReads = under('apps', 'packages')
	? [...submodules(root), ...importedPackages(root, ['apps', 'packages'])]
	: []
// One step: the build, Clippy and tests share this checkout's build output, where Cargo runs one
// at a time.
if (
	touched.some(
		(file) =>
			/\.rs$|(?:^|\/)Cargo\.(?:toml|lock)$/.test(file) ||
			rustReads.some((folder) => file === folder || file.startsWith(`${folder}/`)),
	)
) {
	steps.push({
		name: linted.length > 0 ? 'rust build, clippy and tests' : 'rust build',
		command: 'node',
		args: [
			'scripts/dev-runner.ts',
			'build',
			...linted.flatMap((crate) => ['--clippy', crate]),
			...rustTests.flatMap((crate) => ['--test', crate]),
		],
	})
} else if (linted.length > 0) {
	steps.push({
		name: 'clippy and rust tests',
		command: 'node',
		args: ['scripts/dev-runner.ts', 'clippy', ...linted, '--test', ...rustTests],
	})
}

console.log(`[check] ${changed.length} changed files since ${base.slice(0, 9)}`)
const passedFile = NodePath.join(root, '.data', 'check-passed.json')
const passed = readPassed()
const checkout = checkoutHash()
// Every step runs at once; each one's output is printed whole when it finishes.
const results = await Promise.all(
	steps.map(async (step) => {
		// vp steps read only the checkout and its installed packages, which `checkout` covers. The
		// Rust build and tests skip by their own inputs in the dev runner.
		const key = step.command === 'vp' ? stepKey(step, checkout) : undefined
		if (key && passed[step.name] === key) {
			console.log(`\n[check] ${step.name}\npassed already on these files`)
			return { name: step.name, ok: true, reused: true }
		}
		let ok = true
		let output = ''
		if (step.buildInfo) shareBuildInfo(step.buildInfo, 'in')
		for (const files of batches(step.files ?? [])) {
			const result = await run(step.command, [...step.args, ...files])
			ok &&= result.ok
			output += result.output
		}
		if (ok && step.buildInfo) shareBuildInfo(step.buildInfo, 'out')
		console.log(`\n[check] ${step.name}\n${output.trimEnd()}`)
		if (key) delete passed[step.name]
		if (key && ok) passed[step.name] = key
		return { name: step.name, ok, reused: false }
	}),
)
// A file edited while the steps ran may have been read by one, so no pass is kept then.
if (checkoutHash() === checkout) writePassed(passed)
console.log('\n[check] summary')
for (const { name, ok, reused } of results) {
	console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${reused ? ' (unchanged)' : ''}`)
}
for (const name of failed) console.log(`  FAIL  ${name}`)
for (const name of skipped) console.log(`  skip  ${name}`)
if (failed.length > 0 || results.some((result) => !result.ok)) process.exitCode = 1

/**
 * A typecheck's incremental state, shared by every checkout, so a new
 * worktree checks only what differs from the last check anywhere: about 15 seconds instead of 50
 * for the App. TypeScript stores paths relative to the file and checks each source by its content,
 * so any checkout's state is a safe start. `in` seeds a checkout that has none of its own; `out`
 * shares a passing check's state.
 */
function shareBuildInfo(file: string, direction: 'in' | 'out'): void {
	const primary = git(['worktree', 'list', '--porcelain'])
		.split(/\r?\n/)[0]!
		.slice('worktree '.length)
	const shared = NodePath.join(
		primary,
		'target',
		'dev-shared',
		'typecheck',
		file.replaceAll('/', '_'),
	)
	const local = NodePath.join(root, file)
	try {
		if (direction === 'in') {
			if (!NodeFS.existsSync(local) && NodeFS.existsSync(shared)) {
				NodeFS.mkdirSync(NodePath.dirname(local), { recursive: true })
				NodeFS.copyFileSync(shared, local)
			}
		} else if (NodeFS.existsSync(local)) {
			NodeFS.mkdirSync(NodePath.dirname(shared), { recursive: true })
			const partial = `${shared}.${process.pid}.partial`
			NodeFS.copyFileSync(local, partial)
			NodeFS.renameSync(partial, shared)
		}
	} catch {
		// Another checkout is sharing its own at this moment; this one's check is no slower.
	}
}

/**
 * Every file in the checkout as Git would store it, tracked or not, edited or not, plus what is
 * installed in `node_modules` and the environment the steps inherit.
 */
function checkoutHash(): string {
	const hash = NodeCrypto.createHash('sha256')
	hash.update(git(['ls-files', '-s', '-z'])).update('\0')
	const dirty = [...new Set(git(['ls-files', '-m', '-o', '--exclude-standard', '-z']).split('\0'))]
		.filter(Boolean)
		.sort()
	const present = dirty.filter((file) => NodeFS.existsSync(NodePath.join(root, file)))
	const blobs = new Map(
		present.length > 0
			? git(['hash-object', '--stdin-paths'], present.join('\n'))
					.split('\n')
					.map((blob, index) => [present[index]!, blob.trim()] as const)
			: [],
	)
	for (const file of dirty) hash.update(`${file}\0${blobs.get(file) ?? 'deleted'}\0`)
	const installed = NodePath.join(root, 'node_modules', '.pnpm', 'lock.yaml')
	hash.update(NodeFS.existsSync(installed) ? NodeFS.readFileSync(installed) : 'none').update('\0')
	hash.update(JSON.stringify(Object.entries(process.env).sort(([a], [b]) => (a < b ? -1 : 1))))
	return hash.digest('hex')
}

function stepKey(step: Step, checkout: string): string {
	return NodeCrypto.createHash('sha256')
		.update(JSON.stringify([step.command, step.args, step.files ?? [], checkout]))
		.digest('hex')
}

/** Each vp step's key from when it last passed in this checkout. */
function readPassed(): Record<string, string> {
	try {
		return JSON.parse(NodeFS.readFileSync(passedFile, 'utf8'))
	} catch {
		return {}
	}
}

function writePassed(record: Record<string, string>): void {
	NodeFS.mkdirSync(NodePath.dirname(passedFile), { recursive: true })
	const partial = `${passedFile}.${process.pid}.partial`
	NodeFS.writeFileSync(partial, JSON.stringify(record, null, '\t'))
	NodeFS.renameSync(partial, passedFile)
}

/** The root workspace's crates, with folders relative to the checkout. */
function workspaceCrates() {
	const result = NodeChildProcess.spawnSync(
		'cargo',
		['metadata', '--no-deps', '--offline', '--format-version', '1'],
		{ cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
	)
	if (result.error && 'code' in result.error && result.error.code === 'ENOENT') return 'no cargo'
	if (result.error || result.status !== 0) {
		console.error(result.error?.message ?? result.stderr.trim())
		return 'failed'
	}
	const { packages } = JSON.parse(result.stdout) as {
		packages: ReadonlyArray<{ manifest_path: string; name: string }>
	}
	const checkout = NodeFS.realpathSync.native(root)
	return packages.map((crate) => ({
		name: crate.name,
		folder: NodePath.relative(checkout, NodePath.dirname(crate.manifest_path)).replaceAll(
			'\\',
			'/',
		),
	}))
}

/**
 * The files in groups that keep each command line under cmd.exe's 8191 characters, which Windows
 * applies to vp through its shell. No files is one empty group, so the step still runs once.
 */
function batches(files: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> {
	const groups: string[][] = [[]]
	let length = 0
	for (const file of files) {
		if (length + file.length > 6000 && groups.at(-1)!.length > 0) {
			groups.push([])
			length = 0
		}
		groups.at(-1)!.push(file)
		length += file.length + 3
	}
	return groups
}

/** Whether the command succeeded, and what it printed. */
function run(
	command: string,
	args: ReadonlyArray<string>,
): Promise<{ readonly ok: boolean; readonly output: string }> {
	// Windows runs vp through its .cmd shim, which needs the shell. File names are quoted for it.
	const child =
		process.platform === 'win32' && command === 'vp'
			? NodeChildProcess.spawn([command, ...args.map((arg) => `"${arg}"`)].join(' '), {
					cwd: root,
					shell: true,
				})
			: NodeChildProcess.spawn(command, args, { cwd: root })
	let output = ''
	const collect = (chunk: Buffer) => {
		output += chunk.toString()
	}
	child.stdout?.on('data', collect)
	child.stderr?.on('data', collect)
	return new Promise((resolve) => {
		child.once('error', (error) => resolve({ ok: false, output: `${command}: ${error.message}` }))
		child.once('close', (code) => resolve({ ok: code === 0, output }))
	})
}

function onPath(command: string): boolean {
	const finder = process.platform === 'win32' ? 'where' : 'which'
	return NodeChildProcess.spawnSync(finder, [command], { stdio: 'ignore' }).status === 0
}

function git(args: ReadonlyArray<string>, input?: string): string {
	const result = NodeChildProcess.spawnSync('git', args, {
		encoding: 'utf8',
		input,
		maxBuffer: 64 * 1024 * 1024,
	})
	if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
	return result.stdout.trim()
}
