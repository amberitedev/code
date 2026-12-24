import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { runCargo } from './cargo.ts'
import { localCrates } from './crates.ts'
import { awaitChecks, compilesHere } from './github.ts'
import {
	checkBuild,
	compiledDetails,
	type ProgramBuild,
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
	local: boolean,
): Promise<void> {
	if (crates.length === 0) throw new PrewarmError('test needs the Cargo package names to test.')
	assertKnown(paths, crates)
	if (!compilesHere(local)) return checksOnGitHub(paths, sharedEnv)
	// As in CI, the env files reach the tests only through the engine's compiled settings.
	const env = { ...process.env, SQLX_OFFLINE: 'true' }
	const build = testBuild(paths, sharedEnv, crates)
	if (!(await runTests(paths, env, crates, build))) process.exitCode = 1
}

/**
 * `check [crate...]`: `cargo check` of the App, the Core and the crates, tests included, in this
 * checkout's build output. It builds no program and runs nothing.
 */
export async function checkCrates(
	paths: Checkout,
	sharedEnv: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
	local: boolean,
): Promise<void> {
	assertKnown(paths, crates)
	if (!compilesHere(local)) return checksOnGitHub(paths, sharedEnv)
	await withoutPrograms(paths, checkBuild(paths, sharedEnv, crates), 'check')
}

/**
 * `clippy [crate...]`: Clippy over the crates and their tests, or the whole workspace, with
 * warnings as errors as in CI, in this checkout's build output.
 */
export async function clippyCrates(
	paths: Checkout,
	sharedEnv: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
	local: boolean,
): Promise<void> {
	assertKnown(paths, crates)
	if (!compilesHere(local)) return checksOnGitHub(paths, sharedEnv)
	const packages = crates.length === 0 ? ['--workspace'] : crates.flatMap((c) => ['--package', c])
	const cargoArgs = ['clippy', '--locked', ...packages, '--all-targets', '--', '-D', 'warnings']
	await withoutPrograms(paths, { ...programsBuild(paths, sharedEnv), cargoArgs }, 'clippy')
}

/** GitHub checks every crate together, so an edit to any of them that it does not have counts. */
async function checksOnGitHub(paths: Checkout, sharedEnv: NodeJS.ProcessEnv): Promise<void> {
	const crates = [...localCrates(paths.worktree).values()].map((crate) => crate.name)
	const passed = await awaitChecks(paths.worktree, testBuild(paths, sharedEnv, crates))
	if (!passed) process.exitCode = 1
}

async function withoutPrograms(
	paths: Checkout,
	build: Pick<ProgramBuild, 'cargoArgs' | 'cwd' | 'env' | 'targetDir'>,
	label: string,
): Promise<void> {
	// Tauri only checks that the frontend build folder exists.
	NodeFS.mkdirSync(NodePath.join(paths.worktree, 'apps', 'app', 'dist'), { recursive: true })
	const spec = { env: { ...process.env, SQLX_OFFLINE: 'true' }, label }
	if (!(await runCargo(spec, build, new Set(), build.cargoArgs))) process.exitCode = 1
}

function assertKnown(paths: Checkout, crates: ReadonlyArray<string>): void {
	const known = new Set([...localCrates(paths.worktree).values()].map((crate) => crate.name))
	const unknown = crates.filter((crate) => !known.has(crate))
	if (unknown.length > 0) {
		throw new PrewarmError(`No workspace crate is named ${unknown.join(', ')}.`)
	}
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
