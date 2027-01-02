#!/usr/bin/env node

// CI's fast checks for this branch's changes, so they fail here instead of after a push: lint,
// typos, TOML, knip, typecheck and tests of the affected packages, and for Rust `rustfmt`, the test
// rules and `cargo check`. CI alone builds the Rust programs and runs Clippy and the Rust tests.
// `vp run check:changed [ref]` compares against the merge base with origin/main or <ref>.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import { NodeServices } from '@effect/platform-node'
import * as Effect from 'effect/Effect'
import { ChildProcess, CommandLine } from 'effect/process'
import * as Stream from 'effect/Stream'

import {
	environment,
	hashInputs,
	knipReads,
	lintReads,
	packageFolders,
	type Reads,
	testReads,
	typecheckReads,
	unitTestSetup,
} from './check-inputs.ts'
import { heavyStepsAtOnce, runAll, summarize } from './check-steps.ts'
import { importedPackages, inputContents, submodules } from './checkout.ts'
import { sameCode } from './rust-source.ts'
import { readJson, unitTestRecords, writeJson } from './unit-test-records.ts'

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

// The packages CI typechecks (ci.yml, js job).
const PACKAGES = [
	'apps/backend',
	'packages/shared',
	// Its typecheck holds the hand-written schemas to the types generated from Rust.
	'packages/contracts',
	'packages/fixtures',
	'packages/modrinth-ui-dev',
	'packages/ui',
	'packages/client-runtime',
	'apps/app',
]
// The backend's tests run on their own, and check a ticket that a Core test wrote.
const BACKEND = 'apps/backend'
const SIGNED_TICKET = 'apps/core/src/access/session-ticket.json'

type Step = {
	readonly name: string
	readonly command: string
	readonly args: ReadonlyArray<string>
	/** Takes gigabytes, so only as many of these run at once as fit in memory. */
	readonly heavy?: boolean
	/** Added after `args`, over as many runs as it takes to keep each command line short. */
	readonly files?: ReadonlyArray<string>
	/** What it reads. A pass holds until one of these files changes. Without it, it always runs. */
	readonly reads?: () => Reads
	/** `began` is the checkout as the step starts on it. */
	readonly prepare?: (began: Contents) => void
	/** `passed` only when nothing it reads was edited while it ran. */
	readonly finish?: (passed: boolean, began: Contents) => void
}
type Contents = ReadonlyMap<string, string>
// As it was when a step last ended. Steps add what was edited since.
let contents: Contents = inputContents(root, ['.'])
const tools = environment(root)
// Git lists a submodule as one path, so a moved one counts as all of its files.
const moved = submodules(root).filter((folder) => touched.includes(folder))
const touchedFiles = [
	...touched,
	...[...contents.keys()].filter((file) => moved.some((folder) => file.startsWith(`${folder}/`))),
]
const shared = NodePath.join(
	git(['worktree', 'list', '--porcelain']).split(/\r?\n/)[0]!.slice('worktree '.length),
	'target',
	'dev-shared',
)
const steps: Step[] = []
const skipped: string[] = []
const failed: string[] = []

const scripts = matching(/\.[cm]?[jt]s$/)
if (scripts.length > 0) {
	steps.push({
		name: 'lint',
		command: 'vp',
		args: ['lint', '--deny-warnings'],
		files: scripts,
		reads: () => lintReads,
	})
}
// Any code or manifest change can leave a file, export or dependency unused, so knip reads it all.
if (touched.some((file) => /\.[cm]?[jt]s$|(?:^|\/)package\.json$|^knip\.jsonc$/.test(file))) {
	steps.push({ name: 'knip', command: 'vp', args: ['run', 'knip'], reads: () => knipReads })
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
for (const folder of PACKAGES) {
	const folders = packageFolders(root, contents.keys(), folder)
	// Where the package's typecheck script keeps TypeScript's incremental state.
	const buildInfo = `${folder}/node_modules/.cache/typecheck.tsbuildinfo`
	seedBuildInfo(buildInfo)
	if (touchedFiles.some(typecheckReads(root, folders, buildInfo))) {
		steps.push({
			name: `typecheck ${folder}`,
			command: 'vp',
			args: ['run', '--filter', `./${folder}`, 'typecheck'],
			heavy: true,
			reads: () => typecheckReads(root, folders, buildInfo),
			finish: (passed) => {
				if (passed) shareBuildInfo(buildInfo)
			},
		})
	}
	const reads = testReads(folders, [SIGNED_TICKET])
	if (folder === BACKEND && touchedFiles.some(reads)) {
		steps.push({
			name: `test ${folder}`,
			command: 'vp',
			args: ['run', '--filter', `./${folder}`, 'test'],
			reads: () => reads,
		})
	}
}
// The root test run (vite.config.ts): scripts/ and the unit tests of every package but the backend.
// Vitest runs each test that loaded a file changed since the test last ran, or that failed then.
const records = unitTestRecords(root, NodePath.join(shared, 'unit-tests.json'))
if (touched.some(records.reads())) {
	const setup = (began: Contents) => hashInputs(began, unitTestSetup, tools)
	steps.push({
		name: 'unit tests',
		command: 'vp',
		args: ['test', 'run', '--project', 'unit', '--since-last-run'],
		heavy: true,
		reads: records.reads,
		prepare: (began) => records.prepare(setup(began), began),
		finish: (passed, began) => records.finish(setup(began), began, passed),
	})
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
// Rust also compiles rsfx, a submodule that shows as one path, and the TypeScript packages it
// imports.
const rustReads = under('apps', 'packages')
	? [...submodules(root), ...importedPackages(root, ['apps', 'packages'])]
	: []
const inRustReads = (file: string) =>
	rustReads.some((folder) => file === folder || file.startsWith(`${folder}/`))
// Edits that Cargo compiles to something else. CI still compiles the ones left out.
const compiled = touched.filter((file) => {
	if (/\.md$|(?:^|\/)package\.json$|\.test\.ts$/.test(file)) return false
	return !file.endsWith('.rs') || !sameRust(file)
})
const crates = compiled.length > 0 && under('apps', 'packages') ? workspaceCrates() : []
if (crates === 'no cargo') skipped.push('cargo check (cargo is not installed)')
else if (crates === 'failed') failed.push('cargo check (cargo metadata failed)')
else {
	// A crate's own TypeScript, such as shared's, is not Rust's input unless `import!` reads it.
	const changedCrates = crates
		.filter((crate) =>
			compiled.some(
				(file) => file.startsWith(`${crate.folder}/`) && !/\.(?:[cm]?ts|tsx)$/.test(file),
			),
		)
		.map((crate) => crate.name)
	if (
		changedCrates.length > 0 ||
		compiled.some((file) => /\.rs$|(?:^|\/)Cargo\.(?:toml|lock)$/.test(file) || inRustReads(file))
	) {
		steps.push({
			name: 'cargo check',
			command: 'node',
			args: ['scripts/dev-runner.ts', 'check', ...changedCrates],
			heavy: true,
		})
		const tests = `node scripts/dev-runner.ts test ${changedCrates.join(' ') || '<crate>'}`
		skipped.push(`clippy and rust tests (CI runs them; to test here: ${tests})`)
	} else if (rust.length > 0) {
		skipped.push('cargo check (only comments or layout changed)')
	}
}

console.log(`[check] ${changed.length} changed files since ${base.slice(0, 9)}`)
const passedFile = NodePath.join(root, '.data', 'check-passed.json')
const passed = readJson<Record<string, string>>(passedFile) ?? {}
/** Whether the command succeeded, and what it printed. */
const run = Effect.fn('check.run')(
	function* (command: string, args: ReadonlyArray<string>) {
		// Windows runs vp through its .cmd shim, which needs the shell, and the shell takes one line.
		const child = yield* process.platform === 'win32' && command === 'vp'
			? ChildProcess.make(
					yield* Effect.fromResult(CommandLine.join([command, ...args], { format: 'windows' })),
					{ cwd: root, shell: true },
				)
			: ChildProcess.make(command, args, { cwd: root })
		const [output, code] = yield* Effect.all(
			[Stream.mkString(Stream.decodeText(child.all)), child.exitCode],
			{ concurrency: 'unbounded' },
		)
		return { ok: code === 0, output }
	},
	Effect.scoped,
	(effect, command) =>
		Effect.catch(effect, (error) =>
			Effect.succeed({ ok: false, output: `${command}: ${error.message}` }),
		),
)
// A step's output is printed whole when it finishes, or at the end if it failed, so the end of the log
// says which test or type failed.
const failures: string[] = []
const runStep = Effect.fn('check.step')(function* (step: Step) {
	const started = performance.now()
	const seconds = () => (performance.now() - started) / 1000
	// Another step that ends meanwhile replaces `contents`.
	const began = contents
	const key = (reads: Reads, now: Contents) =>
		hashInputs(now, reads, tools, step.command, step.args, step.files)
	if (step.reads && passed[step.name] === key(step.reads(), began)) {
		return { name: step.name, ok: true, reused: true, seconds: 0 }
	}
	let ok = true
	let output = ''
	step.prepare?.(began)
	for (const files of batches(step.files ?? [])) {
		const result = yield* run(step.command, [...step.args, ...files])
		ok &&= result.ok
		output += result.output
	}
	const report = `\n[check] ${step.name}\n${output.trimEnd()}`
	if (ok) console.log(report)
	else {
		console.log(`\n[check] ${step.name} failed, its output is at the end`)
		failures.push(report)
	}
	if (step.reads) {
		// Asked again, because a typecheck lists what it read. A file edited while the step ran may have
		// been read before or after the edit, so then it has not passed.
		const reads = step.reads()
		contents = inputContents(root, ['.'])
		const now = key(reads, contents)
		const holds = ok && now === key(reads, began)
		step.finish?.(holds, began)
		delete passed[step.name]
		if (holds) passed[step.name] = now
		// Written now, so a run that is stopped keeps the steps that passed.
		writeJson(passedFile, passed)
	}
	return { name: step.name, ok, reused: false, seconds: seconds() }
})
const results = await runAll(steps, runStep, () => heavyStepsAtOnce(NodeOS.freemem())).pipe(
	Effect.provide(NodeServices.layer),
	Effect.runPromise,
)
for (const failure of failures) console.log(failure)
const report = summarize(results, failed, skipped)
console.log(report.lines.join('\n'))
process.exitCode = report.exitCode

/**
 * A typecheck's incremental state is shared by every checkout, so a new worktree checks only what
 * differs from the last check anywhere. This gives it to a checkout that has none of its own.
 */
function seedBuildInfo(file: string): void {
	const local = NodePath.join(root, file)
	const from = NodePath.join(shared, 'typecheck', file.replaceAll('/', '_'))
	if (NodeFS.existsSync(local) || !NodeFS.existsSync(from)) return
	try {
		NodeFS.mkdirSync(NodePath.dirname(local), { recursive: true })
		NodeFS.copyFileSync(from, local)
	} catch {
		// Another checkout is sharing its own at this moment; this one's check is only slower.
	}
}

function shareBuildInfo(file: string): void {
	const to = NodePath.join(shared, 'typecheck', file.replaceAll('/', '_'))
	const partial = `${to}.${process.pid}.partial`
	try {
		NodeFS.mkdirSync(NodePath.dirname(to), { recursive: true })
		NodeFS.copyFileSync(NodePath.join(root, file), partial)
		NodeFS.renameSync(partial, to)
	} catch {
		// Another checkout is reading or sharing its own at this moment.
	}
}

/** Whether a Rust file compiles to what it did at `base`. A new or deleted one does not. */
function sameRust(file: string): boolean {
	const path = NodePath.join(root, file)
	const before = NodeChildProcess.spawnSync('git', ['show', `${base}:${file}`], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
	if (before.status !== 0 || !NodeFS.existsSync(path)) return false
	return sameCode(before.stdout, NodeFS.readFileSync(path, 'utf8'))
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

/** Looked up here, because on a busy computer `where` takes half a second. */
function onPath(command: string): boolean {
	const names = process.platform === 'win32' ? [`${command}.exe`, `${command}.cmd`] : [command]
	return (process.env.PATH ?? '')
		.split(NodePath.delimiter)
		.some((folder) => names.some((name) => NodeFS.existsSync(NodePath.join(folder, name))))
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
