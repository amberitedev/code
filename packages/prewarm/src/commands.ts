import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { runCargo } from './cargo.ts'
import { localCrates } from './crates.ts'
import {
	compiledDetails,
	programKey,
	programsBuild,
	testBuild,
	type TestBuild,
} from './programs.ts'
import { type CargoTimings, recordTiming, takeCargoTimings } from './timings.ts'
import { type Checkout, log, PrewarmError } from './util.ts'

// In a checkout's build output: the latest test runs that passed, by everything that went into them.
const PASSED_TESTS = 'passed-tests.json'
const PASSED_TEST_RUNS = 200

/**
 * `test <crate>...`: one `cargo test` of the crates in this checkout's build output. `sharedEnv` is
 * the settings from the env files, overridden by the environment, which the build reads.
 */
export async function testCrates(
	paths: Checkout,
	sharedEnv: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
): Promise<void> {
	const known = new Set([...localCrates(paths.worktree).values()].map((crate) => crate.name))
	const unknown = crates.filter((crate) => !known.has(crate))
	if (crates.length === 0) throw new PrewarmError('test needs the Cargo package names to test.')
	if (unknown.length > 0) {
		throw new PrewarmError(`No workspace crate is named ${unknown.join(', ')}.`)
	}
	// As in CI, the env files reach the tests only through the engine's compiled settings.
	const env = { ...process.env, SQLX_OFFLINE: 'true' }
	const build = testBuild(paths, sharedEnv, crates)
	if (!(await runTests(paths, env, crates, build))) process.exitCode = 1
}

/**
 * `clippy [crate...] [--test <crate>...]`: Clippy over the crates and their tests, or the whole
 * workspace, with warnings as errors as in CI, in this checkout's build output. The crates after
 * `--test` are tested after it, failed or not.
 */
export async function clippyCrates(
	paths: Checkout,
	sharedEnv: NodeJS.ProcessEnv,
	args: ReadonlyArray<string>,
): Promise<void> {
	const split = args.indexOf('--test')
	const crates = split < 0 ? args : args.slice(0, split)
	const tests = split < 0 ? [] : args.slice(split + 1)
	const known = new Set([...localCrates(paths.worktree).values()].map((crate) => crate.name))
	const unknown = crates.filter((crate) => !known.has(crate))
	if (unknown.length > 0) {
		throw new PrewarmError(`No workspace crate is named ${unknown.join(', ')}.`)
	}
	// Tauri only checks that the frontend build folder exists.
	NodeFS.mkdirSync(NodePath.join(paths.worktree, 'apps', 'app', 'dist'), {
		recursive: true,
	})
	const spec = { env: { ...process.env, SQLX_OFFLINE: 'true' }, label: 'clippy' }
	const packages = crates.length === 0 ? ['--workspace'] : crates.flatMap((c) => ['--package', c])
	const lint = ['clippy', '--locked', ...packages, '--all-targets', '--', '-D', 'warnings']
	const build = programsBuild(paths, sharedEnv)
	if (!(await runCargo(spec, build, new Set(), lint))) process.exitCode = 1
	if (tests.length > 0) await testCrates(paths, sharedEnv, tests)
}

/** Whether the crates' tests compiled and passed. `filter` names the tests to run, all when empty. */
async function runTests(
	paths: Checkout,
	env: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
	build: TestBuild,
	filter: ReadonlyArray<string> = [],
): Promise<boolean> {
	const spec = { env, label: `test ${crates.join(' ')}` }
	const started = performance.now()
	const key = programKey(paths.worktree, build)
	// The tests see this environment too, so a pass counts for it alone.
	const passKey = (programs: string) =>
		NodeCrypto.createHash('sha256')
			.update(programs)
			.update(JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))))
			.digest('hex')
			.slice(0, 20)
	const passedFile = NodePath.join(build.targetDir, PASSED_TESTS)
	const passed = (): ReadonlyArray<string> => {
		try {
			const record: unknown = JSON.parse(NodeFS.readFileSync(passedFile, 'utf8'))
			return Array.isArray(record) ? record.filter((key) => typeof key === 'string') : []
		} catch {
			return []
		}
	}
	// A filtered run passes for its tests alone, so it neither counts as a pass nor takes one.
	if (filter.length === 0 && passed().includes(passKey(key))) {
		log('info', `${spec.label} passed already with these inputs (${passKey(key)})`)
		recordTiming(paths.primary, {
			kind: 'test',
			worktree: paths.worktree,
			crates,
			result: 'ok',
			passedBefore: true,
			ms: { total: Math.round(performance.now() - started) },
		})
		return true
	}
	let compiled: number | undefined
	let timings: CargoTimings | undefined
	let result: 'ok' | 'failed' = 'failed'
	try {
		const built = await runCargo(spec, build, new Set(), [
			...build.cargoArgs,
			'--no-run',
			'--timings',
		])
		timings = takeCargoTimings(build.targetDir)
		if (!built) return false
		compiled = performance.now()
		const run = filter.length > 0 ? [...build.cargoArgs, '--', ...filter] : build.cargoArgs
		if (await runCargo(spec, build, new Set(), run)) result = 'ok'
		// An input edited during the run may not be what was tested.
		if (result === 'ok' && filter.length === 0 && programKey(paths.worktree, build) === key) {
			try {
				writeRecord(passedFile, [passKey(key), ...passed()].slice(0, PASSED_TEST_RUNS))
			} catch (error) {
				log('warning', `${spec.label} passed, but the pass was not recorded: ${String(error)}`)
			}
		}
		return result === 'ok'
	} finally {
		const finished = performance.now()
		recordTiming(paths.primary, {
			kind: 'test',
			worktree: paths.worktree,
			crates,
			result,
			...compiledDetails(paths.worktree, timings ? [timings] : []),
			ms: {
				compile: Math.round((compiled ?? finished) - started),
				...(compiled === undefined ? {} : { test: Math.round(finished - compiled) }),
				total: Math.round(finished - started),
			},
		})
	}
}

/** Written whole, then renamed into place, so a stopped runner never leaves half a record. */
function writeRecord(file: string, record: unknown): void {
	NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
	const partial = `${file}.${process.pid}.partial`
	NodeFS.writeFileSync(partial, JSON.stringify(record, null, '\t'))
	NodeFS.renameSync(partial, file)
}
