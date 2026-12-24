import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { runCargo } from './cargo.ts'
import { awaitPrograms, BUILD_HERE, compilesHere } from './github.ts'
import { importedPackages, localCrates, submodules } from './crates.ts'
import {
	type CargoTimings,
	recordTiming,
	summarizeCargoTimings,
	takeCargoTimings,
} from './timings.ts'
import {
	type Checkout,
	currentBranch,
	git,
	log,
	processIsRunning,
	engineEnvFile,
	programFile,
	readEnv,
	type RunSpec,
} from './util.ts'

/**
 * Rust programs the runner builds itself, in one Cargo run. They are built once per distinct set
 * of inputs, copied into `<cacheDir>/<key>/`, and run from that copy. A checkout whose Rust matches
 * something already built starts without Cargo, and a running program never blocks a build.
 */
export type ProgramBuild = {
	/** Programs built by every checkout, shared. */
	readonly cacheDir: string
	readonly cargoArgs: ReadonlyArray<string>
	/** The checkout to build, where Cargo runs. */
	readonly cwd: string
	/** Settings the build reads. They change the program, so they are part of its key. */
	readonly env: Record<string, string>
	/** Files and folders, relative to the checkout, that the build reads. */
	readonly inputs: ReadonlyArray<string>
	/** The files Cargo writes in `<targetDir>/debug`. */
	readonly programs: ReadonlyArray<string>
	/** This checkout's own build output. */
	readonly targetDir: string
}
/** `cargo test` of some crates, compiled into the programs' build output the way they are. */
export type TestBuild = Omit<ProgramBuild, 'programs'>

// One cached program per distinct set of Rust inputs. Older ones are deleted, except `main`'s.
const CACHED_PROGRAMS = 6

const PROGRAM_PACKAGES = ['--package', 'amberite-app', '--package', 'copal']
/** The programs and their tests build with the same features, so nothing compiles twice. */
const DEV_FEATURES = ['--no-default-features']

/**
 * The App and Core, in one Cargo run. Built apart, Cargo picks dependency features for each on its
 * own and compiles about 250 crates twice, the engine among them.
 */
export function programsBuild(paths: Checkout, env: NodeJS.ProcessEnv): ProgramBuild {
	const appDir = NodePath.join(paths.worktree, 'apps', 'desktop')
	return {
		// What `tauri dev` ran. Without `custom-protocol` the App loads its frontend from devUrl.
		// Core has no default features.
		// `--examples` builds none, but turns on what dev-dependencies add to features, as a test
		// run does, so tests compile no second copy of anything the programs use.
		cargoArgs: ['build', ...PROGRAM_PACKAGES, ...DEV_FEATURES, '--bins', '--examples'],
		cwd: paths.worktree,
		env: {
			...engineBuildEnv(paths, env),
			TAURI_CONFIG: JSON.stringify(
				JSON.parse(NodeFS.readFileSync(NodePath.join(appDir, 'tauri-local.conf.json'), 'utf8')),
			),
		},
		inputs: programInputs(paths, ['amberite-app', 'copal']),
		programs: [programFile('amberite-app'), programFile('copal')],
		...workspaceBuildDirs(paths),
	}
}

/**
 * The engine's build compiles in the settings file `AMBERITE_ENV` names, and the environment's
 * value of a setting wins over it. Every program that may build the engine takes them.
 */
function engineBuildEnv(paths: Checkout, env: NodeJS.ProcessEnv): Record<string, string> {
	const engineDir = NodePath.join(paths.worktree, 'packages', 'engine')
	const names = [
		'AMBERITE_ENV',
		...Object.keys(readEnv(NodePath.join(engineDir, engineEnvFile(env)))),
	]
	return Object.fromEntries(
		names.flatMap((name) => {
			const value = env[name]
			return value === undefined ? [] : [[name, value] as const]
		}),
	)
}

/** What building these crates reads, the App's and Core's among them, and with `tests` their tests. */
function programInputs(
	paths: Checkout,
	packageNames: ReadonlyArray<string>,
	options?: { readonly tests: boolean },
): ReadonlyArray<string> {
	const inputs = workspaceInputs(paths, packageNames, options)
	// The App's version comes from the frontend.
	return packageNames.includes('amberite-app') ? [...inputs, 'apps/app/package.json'] : inputs
}

/**
 * What programs in the root Cargo workspace (the App and Core) may read: the workspace settings
 * and the folders of `packageNames` and every local crate they build with. Crates they do not use,
 * such as labrinth, change without rebuilding them. When unsure whether a build reads something,
 * list it: a stale program is the worst outcome. Tests also build development-only crates.
 */
function workspaceInputs(
	paths: Checkout,
	packageNames: ReadonlyArray<string>,
	options?: { readonly tests: boolean },
): ReadonlyArray<string> {
	const settings = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', '.cargo']
	const crates = localCrates(paths.worktree)
	const roots = [...crates.values()].filter((crate) => packageNames.includes(crate.name))
	// The manifests do not read. Cargo prints why when it builds; until then, assume anything.
	if (roots.length < packageNames.length) return [...settings, 'apps', 'packages']
	const folders = new Set<string>()
	const visit = (folder: string) => {
		if (folders.has(folder)) return
		folders.add(folder)
		for (const dependency of crates.get(folder)?.dependencies ?? []) visit(dependency)
	}
	for (const root of roots) {
		visit(root.folder)
		if (options?.tests) for (const dependency of root.devDependencies) visit(dependency)
	}
	const checkout = NodeFS.realpathSync.native(paths.worktree)
	const nested = submodules(paths.worktree)
	// A crate inside a submodule (rsfx) counts its whole submodule, which `inputContents` hashes.
	const own = [...folders].map((folder) => {
		const file = NodePath.relative(checkout, folder).replaceAll('\\', '/')
		return nested.find((submodule) => file.startsWith(`${submodule}/`)) ?? file
	})
	return [...settings, ...new Set(own), ...importedPackages(paths.worktree, own)]
}

/**
 * Each checkout compiles into its own `target/dev`, so builds never wait on each other or replace
 * each other's output; `seedBuildOutput` starts it from another checkout's.
 * Finished programs go to one folder every checkout shares.
 */
function workspaceBuildDirs(paths: Checkout): Pick<ProgramBuild, 'cacheDir' | 'targetDir'> {
	return {
		cacheDir: NodePath.join(paths.primary, 'target', 'dev-bin'),
		targetDir: NodePath.join(paths.worktree, 'target', 'dev'),
	}
}

/**
 * Names a program by everything that goes into building it, wherever the checkout is. Two
 * checkouts with the same key can run the same program. With `commit`, the key of a checkout of
 * that commit with nothing edited.
 */
export function programKey(
	worktree: string,
	build: Pick<ProgramBuild, 'cargoArgs' | 'env' | 'inputs'>,
	commit?: string,
): string {
	const hash = NodeCrypto.createHash('sha256')
	const add = (...parts: ReadonlyArray<string>) => {
		for (const part of parts) hash.update(part).update('\0')
	}
	add(process.platform, process.arch, ...build.cargoArgs)
	add(JSON.stringify(Object.entries(build.env).sort(([left], [right]) => (left < right ? -1 : 1))))
	const contents =
		commit === undefined
			? inputContents(worktree, build)
			: committedContents(worktree, build, commit)
	for (const file of [...contents.keys()].sort()) add(file, contents.get(file)!)
	return hash.digest('hex').slice(0, 20)
}

/**
 * Every file the build reads, relative to the checkout with `/`, and its content as Git would
 * store it, so the same content gives the same hash whether it is committed, staged, edited, or new.
 */
export function inputContents(
	worktree: string,
	build: Pick<ProgramBuild, 'inputs'>,
): Map<string, string> {
	const contents = new Map<string, string>()
	for (const entry of git(['ls-files', '-s', '-z', '--', ...build.inputs], worktree).split('\0')) {
		const [details, file] = entry.split('\t')
		if (details && file) contents.set(file, details.split(' ')[1]!)
	}
	const edited = git(
		['ls-files', '-m', '-o', '--exclude-standard', '-z', '--', ...build.inputs],
		worktree,
	)
		.split('\0')
		.filter(Boolean)
	// Git lists a submodule as one commit, which misses its edits, so its own files are hashed.
	const within = submodules(worktree).filter((submodule) =>
		build.inputs.some(
			(input) => input === '.' || submodule === input || submodule.startsWith(`${input}/`),
		),
	)
	const present = edited.filter(
		(file) => !within.includes(file) && NodeFS.existsSync(NodePath.join(worktree, file)),
	)
	for (const file of edited) contents.delete(file)
	for (const submodule of within) {
		contents.delete(submodule)
		const folder = NodePath.join(worktree, submodule)
		if (!NodeFS.existsSync(NodePath.join(folder, '.git'))) contents.set(submodule, 'missing')
		else {
			const files = inputContents(folder, { inputs: ['.'] })
			for (const [file, hash] of files) contents.set(`${submodule}/${file}`, hash)
		}
	}
	if (present.length > 0) {
		const hashes = git(['hash-object', '--stdin-paths'], worktree, present.join('\n')).split('\n')
		present.forEach((file, index) => contents.set(file, hashes[index]!.trim()))
	}
	return contents
}

/** `inputContents` as `commit` has them. */
function committedContents(
	worktree: string,
	build: Pick<ProgramBuild, 'inputs'>,
	commit: string,
): Map<string, string> {
	const tree = (cwd: string, treeish: string, paths: ReadonlyArray<string>) =>
		git(['ls-tree', '-r', '-z', treeish, '--', ...paths], cwd)
			.split('\0')
			.flatMap((entry) => {
				const { file, object, type } =
					/^\d+ (?<type>\w+) (?<object>\w+)\t(?<file>.+)$/s.exec(entry)?.groups ?? {}
				return file && object && type ? [{ file, object, type }] : []
			})
	const contents = new Map<string, string>()
	for (const { file, object, type } of tree(worktree, commit, build.inputs)) {
		if (type !== 'commit') contents.set(file, object)
		else {
			for (const inner of tree(NodePath.join(worktree, file), object, ['.'])) {
				contents.set(`${file}/${inner.file}`, inner.object)
			}
		}
	}
	return contents
}

/** Builds in progress in this runner by key, so the App and Core wait on one Cargo run. */
const programBuilds = new Map<string, Promise<string | undefined>>()

/**
 * The folder holding this build's programs for its current inputs, built first when there is
 * none. `undefined` when the build failed or the runner is stopping.
 */
export function ensureProgram(
	worktree: string,
	spec: RunSpec,
	build: ProgramBuild,
	builds: Set<NodeChildProcess.ChildProcess>,
	stopped: () => boolean,
): Promise<string | undefined> {
	const key = programKey(worktree, build)
	const running = programBuilds.get(key)
	if (running) return running
	const built = buildProgram(worktree, spec, build, builds, stopped, key).finally(() =>
		programBuilds.delete(key),
	)
	programBuilds.set(key, built)
	return built
}

/**
 * Puts the programs for this checkout's current inputs in the cache when CI built them, so a later
 * start finds them. It never compiles. False when there are none.
 */
export async function fetchPrograms(paths: Checkout, env: NodeJS.ProcessEnv): Promise<boolean> {
	const build = programsBuild(paths, env)
	const key = programKey(paths.worktree, build)
	if (programsReady(build, key)) return true
	const started = performance.now()
	if (!(await downloadPrograms(paths.worktree, build, key, new Set(), () => false))) return false
	recordDownload(paths.primary, paths.worktree, build, key, performance.now() - started)
	return true
}

/** Whether the cache has every program of this build. */
function programsReady(build: Pick<ProgramBuild, 'cacheDir' | 'programs'>, key: string): boolean {
	return build.programs.every((program) =>
		NodeFS.existsSync(NodePath.join(build.cacheDir, key, program)),
	)
}

function recordDownload(
	primary: string,
	worktree: string,
	build: Pick<ProgramBuild, 'programs'>,
	key: string,
	ms: number,
): void {
	const download = Math.round(ms)
	recordTiming(primary, {
		kind: 'build',
		worktree,
		program: build.programs.join(' '),
		key,
		result: 'ok',
		ms: { download, total: download },
	})
}

async function buildProgram(
	worktree: string,
	spec: RunSpec,
	build: ProgramBuild,
	builds: Set<NodeChildProcess.ChildProcess>,
	stopped: () => boolean,
	initialKey: string,
): Promise<string | undefined> {
	const cache = build.cacheDir
	const cached = (key: string) => NodePath.join(cache, key)
	const complete = (key: string) => programsReady(build, key)
	let key = initialKey
	// The shared program folder is <primary>/target/dev-bin.
	const primary = NodePath.resolve(cache, '..', '..')
	const asked = performance.now()
	if (complete(key)) {
		log('info', `${spec.label} using ${cached(key)}`)
	} else if (await downloadPrograms(worktree, build, key, builds, stopped)) {
		log('info', `${spec.label} downloaded ${cached(key)}, built by CI`)
		recordDownload(primary, worktree, build, key, performance.now() - asked)
	} else if (!compilesHere(spec.local)) {
		const built = await awaitPrograms(worktree, build, key, stopped)
		const ready = built && (await downloadPrograms(worktree, build, key, builds, stopped))
		if (built && !ready && !stopped()) {
			const why = 'has no programs for these settings, or they did not download'
			log('error', `GitHub built this Rust, but ${why}. Run this again, or ${BUILD_HERE}.`)
		}
		const waited = Math.round(performance.now() - asked)
		recordTiming(primary, {
			kind: 'build',
			worktree,
			program: build.programs.join(' '),
			key,
			result: ready ? 'ok' : stopped() ? 'cancelled' : 'failed',
			ms: { waited, total: waited },
		})
		if (!ready) return undefined
		log('info', `${spec.label} downloaded ${cached(key)}, built by GitHub`)
	} else {
		const started = performance.now()
		// Looking for a download that was not there, before compiling.
		const lookup = started - asked
		const timings: CargoTimings[] = []
		let result: 'ok' | 'failed' = 'failed'
		try {
			while (!complete(key)) {
				if (stopped()) return undefined
				log('info', `${spec.label} building ${build.programs.join(', ')} (${key})`)
				const built = await runCargo(spec, build, builds, [...build.cargoArgs, '--timings'])
				const report = takeCargoTimings(build.targetDir)
				if (report) timings.push(report)
				if (!built) return undefined
				const builtKey = programKey(worktree, build)
				// An input edited during the run makes the output a mix, so it compiles again.
				if (builtKey === key) saveProgram(build, cached(key))
				key = builtKey
			}
			result = 'ok'
		} finally {
			const total = performance.now() - started
			recordTiming(primary, {
				kind: 'build',
				worktree,
				program: build.programs.join(' '),
				key,
				result,
				...compiledDetails(worktree, timings),
				ms: { lookup: Math.round(lookup), total: Math.round(lookup + total) },
			})
		}
	}
	const used = new Date()
	try {
		NodeFS.utimesSync(cached(key), used, used)
	} catch {
		// Pruned by another checkout this instant: starting fails, and the next start builds it again.
	}
	// Other checkouts prune this folder too.
	const keys = NodeFS.readdirSync(cache)
		.flatMap((entry) => {
			try {
				return [{ entry, at: NodeFS.statSync(NodePath.join(cache, entry)).mtimeMs }]
			} catch {
				return []
			}
		})
		.sort((left, right) => right.at - left.at)
	if (keys.length <= CACHED_PROGRAMS) return cached(key)
	// Every new checkout starts from `main`'s programs, however many edits were built since.
	const kept = new Set([key])
	try {
		kept.add(programKey(worktree, build, `origin/${PROGRAMS_BRANCH}`))
	} catch {
		// No `main` fetched here, or not the submodule commit it names.
	}
	for (const { entry } of keys.slice(CACHED_PROGRAMS).filter(({ entry }) => !kept.has(entry))) {
		try {
			NodeFS.rmSync(NodePath.join(cache, entry), { recursive: true })
		} catch {
			// Still running in another checkout.
		}
	}
	return cached(key)
}

/** The artifact CI keeps a build's programs in, and a checkout with the same key looks for. */
export function programsArtifact(key: string): string {
	return `programs-${process.platform}-${process.arch}-${key}`
}

const PROGRAMS_WORKFLOW = '.github/workflows/dev-programs.yml'
const PROGRAMS_BRANCH = 'main'

/**
 * Fetches the programs CI built for this key into the cache. False when there are none, or `gh` is
 * missing, signed out or offline. It runs what it downloads, so only a run of the programs workflow
 * that someone with write access started counts, in this repository, for a commit on the default
 * branch or one this checkout is built on, whose code it runs anyway.
 */
async function downloadPrograms(
	worktree: string,
	build: Pick<ProgramBuild, 'cacheDir' | 'programs'>,
	key: string,
	children: Set<NodeChildProcess.ChildProcess>,
	stopped: () => boolean,
): Promise<boolean> {
	// CI builds them for Windows only.
	if (process.platform !== 'win32') return false
	/** What the command printed, or `undefined` when it failed or the runner is stopping. */
	const run = (
		command: string,
		args: ReadonlyArray<string>,
		timeout: number,
		stdout: 'pipe' | number = 'pipe',
	) =>
		new Promise<string | undefined>((resolve) => {
			if (stopped()) return resolve(undefined)
			const child = NodeChildProcess.spawn(command, args, {
				cwd: worktree,
				stdio: ['ignore', stdout, 'ignore'],
				timeout,
				windowsHide: true,
			})
			children.add(child)
			let output = ''
			child.stdout?.on('data', (chunk: Buffer) => {
				output += chunk.toString()
			})
			// A command that is not installed fails without closing.
			child.once('error', () => {
				children.delete(child)
				resolve(undefined)
			})
			child.once('close', (code) => {
				children.delete(child)
				resolve(code === 0 ? output : undefined)
			})
		})
	const api = (path: string, timeout = 30_000, stdout?: number) =>
		run('gh', ['api', `repos/{owner}/{repo}/actions/${path}`], timeout, stdout)
	// Fetched beside the cache and renamed into it, so a half-fetched folder is never taken for
	// programs, and no other checkout meets it while it tidies the cache.
	const staging = `${build.cacheDir}-fetch`
	const partial = NodePath.join(staging, `${key}.${process.pid}`)
	const archive = `${partial}.zip`
	try {
		// A runner that was killed mid-fetch could not remove its own.
		for (const entry of NodeFS.existsSync(staging) ? NodeFS.readdirSync(staging) : []) {
			if (processIsRunning(Number(entry.split('.')[1]))) continue
			try {
				NodeFS.rmSync(NodePath.join(staging, entry), { recursive: true, force: true })
			} catch {
				// Still held, or another checkout is removing it: a later fetch tries again.
			}
		}
		// This checkout's setup, or another checkout, may be fetching the same programs right now.
		const fetching = () =>
			NodeFS.existsSync(staging) &&
			NodeFS.readdirSync(staging).some((entry) => {
				const [theirs, pid, archive] = entry.split('.')
				return (
					!archive && theirs === key && Number(pid) !== process.pid && processIsRunning(Number(pid))
				)
			})
		// Not for longer than a download may take: Windows can give a killed runner's PID to another.
		const giveUp = Date.now() + 6 * 60_000
		if (!programsReady(build, key) && fetching())
			log('info', 'waiting for the App and Core another process is downloading')
		while (!programsReady(build, key) && fetching() && Date.now() < giveUp) {
			if (stopped()) return false
			await new Promise((resolve) => setTimeout(resolve, 250))
		}
		if (programsReady(build, key)) return true
		// Says so to the others, until it is renamed into the cache or removed below.
		NodeFS.mkdirSync(partial, { recursive: true })
		const listed = await api(`artifacts?name=${programsArtifact(key)}&per_page=100`)
		if (listed === undefined) return false
		const { artifacts } = JSON.parse(listed) as {
			artifacts: ReadonlyArray<{
				readonly expired: boolean
				readonly id: number
				readonly workflow_run?: {
					readonly head_repository_id: number
					readonly id: number
					readonly repository_id: number
				}
			}>
		}
		let trusted: number | undefined
		for (const { expired, id, workflow_run: listing } of artifacts) {
			if (
				expired ||
				typeof listing?.repository_id !== 'number' ||
				listing.head_repository_id !== listing.repository_id
			) {
				continue
			}
			// The listing's branch name can be a tag's or a pull request's head, so the run's own
			// commit, event and workflow decide.
			const details = await api(`runs/${listing.id}`)
			if (details === undefined) continue
			const { event, head_sha, path } = JSON.parse(details) as {
				readonly event: string
				readonly head_sha: string
				readonly path: string
			}
			const within = (commit: string) =>
				run('git', ['merge-base', '--is-ancestor', head_sha, commit], 30_000)
			const onBranch =
				(await within(`origin/${PROGRAMS_BRANCH}`)) !== undefined ||
				(await within('HEAD')) !== undefined
			const started = event === 'push' || event === 'workflow_dispatch'
			if (started && path === PROGRAMS_WORKFLOW && onBranch) {
				trusted = id
				break
			}
		}
		if (trusted === undefined) return false
		const file = NodeFS.openSync(archive, 'w')
		let fetched: string | undefined
		try {
			fetched = await api(`artifacts/${trusted}/zip`, 5 * 60_000, file)
		} finally {
			NodeFS.closeSync(file)
		}
		// Windows' own `tar` reads zip archives; the one Git brings does not.
		const tar = NodePath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
		if (fetched === undefined) return false
		if ((await run(tar, ['-xf', archive, '-C', partial], 60_000)) === undefined) return false
		if (!build.programs.every((program) => NodeFS.existsSync(NodePath.join(partial, program)))) {
			return false
		}
		// A machine that has never built has no cache yet.
		NodeFS.mkdirSync(build.cacheDir, { recursive: true })
		NodeFS.renameSync(partial, NodePath.join(build.cacheDir, key))
		return true
	} catch {
		// Not answered as expected, or another checkout put the programs there first.
		return programsReady(build, key)
	} finally {
		// Windows may still hold what was just written, and a failed tidy must not fail the build.
		for (const left of [archive, partial]) {
			try {
				NodeFS.rmSync(left, { recursive: true, force: true })
			} catch {
				// Left for the next fetch.
			}
		}
	}
}

/** What a build or test run's timing line says about what compiled, from Cargo's `--timings`. */
export function compiledDetails(worktree: string, timings: ReadonlyArray<CargoTimings>) {
	const names = new Set([...localCrates(worktree).values()].map((crate) => crate.name))
	return { branch: currentBranch(worktree), ...summarizeCargoTimings(timings, names) }
}

/**
 * Copies the built programs into `folder`. Another checkout with the same inputs may have saved
 * them first and be running them, and Windows cannot replace a running program, so a program
 * already there is kept.
 */
function saveProgram(build: ProgramBuild, folder: string): void {
	NodeFS.mkdirSync(folder, { recursive: true })
	for (const program of build.programs) {
		const target = NodePath.join(folder, program)
		if (NodeFS.existsSync(target)) continue
		const partial = `${target}.${process.pid}.partial`
		NodeFS.copyFileSync(NodePath.join(build.targetDir, 'debug', program), partial)
		try {
			NodeFS.renameSync(partial, target)
		} catch (error) {
			NodeFS.rmSync(partial, { force: true })
			if (!NodeFS.existsSync(target)) throw error
		}
	}
}

/**
 * The programs' packages and features with `crates` beside them, so every other crate is the one
 * the programs compile. The crates' own default features come back on, except the App's, which the
 * programs leave off.
 */
function besidePrograms(paths: Checkout, crates: ReadonlyArray<string>): ReadonlyArray<string> {
	const defaults = [...localCrates(paths.worktree).values()].filter(
		(crate) =>
			crates.includes(crate.name) &&
			crate.features.includes('default') &&
			crate.name !== 'amberite-app',
	)
	return [
		...PROGRAM_PACKAGES,
		...crates.flatMap((crate) => (PROGRAM_PACKAGES.includes(crate) ? [] : ['--package', crate])),
		...DEV_FEATURES,
		...defaults.flatMap((crate) => ['--features', `${crate.name}/default`]),
	]
}

/** `cargo check` of the App, the Core and `crates`, and of what their tests compile. */
export function checkBuild(
	paths: Checkout,
	env: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
): Omit<TestBuild, 'inputs'> {
	return {
		...programsBuild(paths, env),
		cargoArgs: ['check', '--locked', ...besidePrograms(paths, crates), '--all-targets'],
	}
}

export function testBuild(
	paths: Checkout,
	env: NodeJS.ProcessEnv,
	crates: ReadonlyArray<string>,
): TestBuild {
	const tested = [...localCrates(paths.worktree).values()].filter((crate) =>
		crates.includes(crate.name),
	)
	const { cargoArgs: _, programs: __, ...shared } = programsBuild(paths, env)
	const targets = tested.flatMap((crate) => crate.testTargets)
	return {
		...shared,
		// Target flags pick only the tested crates' tests.
		cargoArgs: [
			'test',
			'--locked',
			...besidePrograms(paths, crates),
			// Cargo takes `--lib` once, for every selected package.
			...(targets.includes('--lib') ? ['--lib'] : []),
			...targets.filter((target) => target !== '--lib'),
		],
		inputs: programInputs(paths, crates, { tests: true }),
	}
}
