#!/usr/bin/env node

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeNet from 'node:net'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import * as NodeReadline from 'node:readline'
import * as NodeURL from 'node:url'
import * as NodeUtil from 'node:util'

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'

import { writeLocalWranglerConfig } from './wrangler-config.ts'
import {
	type ConnectedRunner,
	connectRunner,
	current,
	devLogPath,
	NOT_RUNNING,
	Runner,
	statuses,
	untilReady,
	withRunner,
} from './dev/client.ts'
import { socketPath, type Status } from './dev/protocol.ts'
import { COCKPIT_COMMANDS, Launcher, LaunchError, PageError, run } from './dev/runner.ts'
import {
	type CargoTimings,
	recordTiming,
	summarizeCargoTimings,
	takeCargoTimings,
} from './timings.ts'

const BASE_PORTS = {
	app: 1420,
	backend: 8787,
	core: 16662,
} as const
const MAX_HASH_OFFSET = 3000
const MAX_PORT = 65_535
/** The stack a checkout starts with before any fixture names one. */
const DEFAULT_FIXTURE = 'default'
/** Accounts `app +` signs new Apps in to, in order. */
const NEW_ACCOUNTS = ['carol', 'dave', 'erin', 'frank', 'grace', 'heidi']
const RUNNER_FLAGS = ['--hide-windows', '--held', '--open-tabs']
/** `dev app` runs the App side only, `dev core` the Core side only. See [`RunnerInput`]. */
const MODES = ['app', 'core'] as const
/** Set, to the runner's PID, on the fixture a runner applies as its first start. */
const FIRST_APPLY = 'DEV_RUNNER_FIRST_APPLY'
const PORT_PROBE_HOSTS = ['127.0.0.1', '::1'] as const
// One cached program per distinct set of Rust inputs. Older ones are deleted.
const CACHED_PROGRAMS = 6
// In a checkout's build output: the latest test runs that passed, by everything that went into them.
const PASSED_TESTS = 'passed-tests.json'
const PASSED_TEST_RUNS = 200
// In a checkout's build output: rewritten as each Cargo run starts, and one `<name>.<pid>.<id>`
// file per Cargo run in progress. Another checkout copies the output only while neither changes.
const CARGO_STARTED = 'cargo-started'
const CARGO_RUNNING = 'cargo-running'
// What a new build output takes from another: every crate it compiled.
const SEEDED_FOLDERS = ['deps', 'build', '.fingerprint']
const SEED_COPIES = 64
// The checkouts that ran Cargo most recently, of which a new build output takes the closest.
const SEED_CANDIDATES = 6
const SEED_LOCK = 'seed.lock'
const FETCH_BAD_PORTS = new Set([
	0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
	103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
	512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
	995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
	6669, 6679, 6697, 10080,
])

export type DevPorts = {
	readonly app: number
	readonly backend: number
	/** The first Core's port. Any further Core takes a free one when it starts. */
	readonly core: number
}

type PortAvailabilityCheck = (port: number, hosts: ReadonlyArray<string>) => Promise<boolean>
export type WorktreePaths = {
	/** One folder per App, numbered by its place in the stack. */
	readonly appsData: string
	/** One folder per Core, numbered the same way. */
	readonly coresData: string
	readonly data: string
	readonly primary: string
	readonly runtime: string
	/** The Apps and Cores the last applied fixture declared. See [`StackShape`]. */
	readonly stack: string
	readonly worktree: string
}
/**
 * `.data/stack.json`: which Apps and Cores run. A fixture writes it when it is applied, and a
 * later start reads it, so the stack comes back the way the fixture left it.
 */
export type StackShape = {
	/** Each App is signed in to the account of the same name. */
	readonly apps: ReadonlyArray<{ readonly name: string }>
	readonly cores: number
	/** Changes with every apply, so whoever wrote the file can tell when the runner has read it. */
	readonly id: string
	/** The fixture file that was applied, which `reset` applies again. */
	readonly fixture?: string
}
type RunnerInput = {
	/** Applied as the stack starts. Without one it starts on the checkout's data. */
	readonly fixture: string | undefined
	/** Start only what holds no data, and leave the backend, Cores and Apps to a fixture. */
	readonly held: boolean
	/** Apps run without a window on the desktop and are used from browser tabs. */
	readonly hideWindows: boolean
	/** Each App's tab opens in the default browser once the stack is first ready. */
	readonly openTabs: boolean
	/**
	 * `app` leaves the Cores stopped, `core` the Apps and the frontend. A fixture needs every
	 * program, so it starts them all, the unwanted Apps hidden, and they stop once it is applied.
	 */
	readonly mode: 'all' | (typeof MODES)[number]
	/** How many of the stack's Apps run, from the first. The rest wait for `app`. */
	readonly apps: number
}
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
	/** Gitignored files, as absolute paths, that the build reads. */
	readonly ignoredInputs: ReadonlyArray<string>
	/** Files and folders, relative to the checkout, that the build reads. */
	readonly inputs: ReadonlyArray<string>
	/** The files Cargo writes in `<targetDir>/debug`. */
	readonly programs: ReadonlyArray<string>
	/** This checkout's own build output. */
	readonly targetDir: string
}
/** `cargo test` of some crates, compiled into the programs' build output the way they are. */
export type TestBuild = Omit<ProgramBuild, 'programs'>
export type ProcessSpec = {
	readonly args: ReadonlyArray<string>
	/** Set when the process is a Rust program: the build and its file. Otherwise the arguments go to `vp`. */
	readonly program?: { readonly build: ProgramBuild; readonly file: string }
	readonly cwd: string
	readonly env: NodeJS.ProcessEnv
	readonly label: string
}
/** Where a dev App serves its local API. See [`appLocalAddresses`]. */
export type LocalAddress = {
	readonly port: number
	readonly secret: string
}
type RunningProcess = {
	readonly child: NodeChildProcess.ChildProcess
	readonly done: Promise<number>
	readonly label: string
}
type LogLevel = 'error' | 'info' | 'warning'
/** .data/runtime.json: the runner's status, and when its process was created. The PID and tab
 * URLs are gone once it has stopped. */
type RuntimeFile = Omit<Status, 'pid' | 'apps'> & {
	readonly pid?: number
	readonly started?: string
	readonly apps: ReadonlyArray<
		Omit<Status['apps'][number], 'tabUrl'> & { readonly tabUrl?: string }
	>
}

export class DevRunnerError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'DevRunnerError'
	}
}

export function isBrowserAllowedPort(port: number): boolean {
	return !FETCH_BAD_PORTS.has(port)
}

export function portsForOffset(offset: number): DevPorts {
	return {
		app: BASE_PORTS.app + offset,
		backend: BASE_PORTS.backend + offset,
		core: BASE_PORTS.core + offset,
	}
}

export function resolveStartOffset(input: {
	readonly devInstance?: string
	readonly explicitOffset?: string
	readonly primaryPath: string
	readonly worktreePath: string
}): { readonly offset: number; readonly source: string } {
	const explicit = input.explicitOffset?.trim()
	if (explicit) {
		if (!/^\d+$/.test(explicit)) {
			throw new DevRunnerError(`PORT_OFFSET must be a non-negative integer; received ${explicit}.`)
		}
		return { offset: Number(explicit), source: `PORT_OFFSET=${explicit}` }
	}

	const instance = input.devInstance?.trim()
	if (instance) {
		if (/^\d+$/.test(instance)) {
			return { offset: Number(instance), source: `numeric DEV_INSTANCE=${instance}` }
		}
		return {
			offset: (stableHash(instance) % MAX_HASH_OFFSET) + 1,
			source: `hashed DEV_INSTANCE=${instance}`,
		}
	}

	if (samePath(input.primaryPath, input.worktreePath)) {
		return { offset: 0, source: 'primary checkout' }
	}

	return {
		offset: (stableHash(input.worktreePath) % MAX_HASH_OFFSET) + 1,
		source: `worktree ${input.worktreePath}`,
	}
}

export async function findFirstAvailableOffset(input: {
	readonly checkPort?: PortAvailabilityCheck
	readonly startOffset: number
}): Promise<number> {
	const requiredPorts = ['app', 'backend', 'core'] as const
	const checkPort = input.checkPort ?? portIsAvailable

	for (let offset = input.startOffset; offset <= MAX_PORT; offset += 1) {
		const ports = portsForOffset(offset)
		if (requiredPorts.some((name) => ports[name] > MAX_PORT)) break
		if (requiredPorts.some((name) => !isBrowserAllowedPort(ports[name]))) continue

		const available = await Promise.all(
			requiredPorts.map((name) => checkPort(ports[name], PORT_PROBE_HOSTS)),
		)
		if (available.every(Boolean)) return offset
	}

	throw new DevRunnerError(`No development ports are available from offset ${input.startOffset}.`)
}

export function createRuntimeEnvironment(input: {
	readonly baseEnv: NodeJS.ProcessEnv
	readonly ports: DevPorts
}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...input.baseEnv }
	delete env.HOST
	delete env.PORT
	env.ACCOUNT_API_URL = `http://127.0.0.1:${input.ports.backend}`
	env.VITE_ACCOUNT_API_URL = env.ACCOUNT_API_URL
	return env
}

/** That many free loopback ports. */
async function pickFreePorts(count: number): Promise<ReadonlyArray<number>> {
	// Every listener stays open until all ports are read, so no two picks get the same one.
	const servers = await Promise.all(
		Array.from(
			{ length: count },
			() =>
				new Promise<{ readonly port: number; readonly server: NodeNet.Server }>(
					(resolve, reject) => {
						const server = NodeNet.createServer()
						server.once('error', reject)
						server.listen({ host: '127.0.0.1', port: 0 }, () => {
							// Keeps no runner alive when another pick fails before these are closed.
							server.unref()
							const address = server.address()
							if (typeof address === 'object' && address) resolve({ port: address.port, server })
							else reject(new DevRunnerError('Could not pick a free local port.'))
						})
					},
				),
		),
	)
	for (const { server } of servers) server.close()
	return servers.map(({ port }) => port)
}

/**
 * Each App's local address, kept in `.data/local-api.json` by the App's name, which its tab URL
 * carries, so the URL stays the same across restarts and fixtures. A kept port that is taken or
 * unusable is replaced, and so is an unusable secret.
 */
export async function appLocalAddresses(
	data: string,
	names: ReadonlyArray<string>,
): Promise<ReadonlyArray<LocalAddress>> {
	const file = NodePath.join(data, 'local-api.json')
	let kept: Record<string, unknown> = {}
	try {
		const value: unknown = JSON.parse(NodeFS.readFileSync(file, 'utf8'))
		if (isRecord(value)) kept = value
	} catch {
		// None kept yet.
	}
	const keptFor = (name: string) => {
		const entry = kept[name]
		if (!isRecord(entry)) return {}
		const { port, secret } = entry
		return {
			port:
				typeof port === 'number' &&
				Number.isInteger(port) &&
				port > 0 &&
				port <= MAX_PORT &&
				isBrowserAllowedPort(port)
					? port
					: undefined,
			secret: typeof secret === 'string' && /^[0-9a-f]{64}$/.test(secret) ? secret : undefined,
		}
	}
	const ports = await Promise.all(
		names.map(async (name, index) => {
			const { port } = keptFor(name)
			// Two Apps kept with one port: the later one gets a new port.
			const twice = names.slice(0, index).some((other) => keptFor(other).port === port)
			return port !== undefined && !twice && (await canListen(port, '127.0.0.1')) ? port : undefined
		}),
	)
	const missing = ports.filter((port) => port === undefined).length
	const taken = new Set(Object.keys(kept).map((name) => keptFor(name).port))
	const fresh =
		missing === 0
			? []
			: (await pickFreePorts(missing + taken.size)).filter((port) => !taken.has(port))
	const addresses = names.map((name, index) => ({
		port: ports[index] ?? fresh.pop()!,
		secret: keptFor(name).secret ?? NodeCrypto.randomBytes(32).toString('hex'),
	}))
	NodeFS.mkdirSync(data, { recursive: true })
	const updated = { ...kept, ...Object.fromEntries(names.map((name, i) => [name, addresses[i]])) }
	NodeFS.writeFileSync(file, JSON.stringify(updated), { mode: 0o600 })
	return addresses
}

/** An App's own origin, named after its account: its window's and its tab's dev URL. */
const appOrigin = (name: string, vitePort: number) =>
	`http://${name.replaceAll('_', '-')}.localhost:${vitePort}`

/**
 * An App's tab, with the App's local API base in the `#local=` fragment, where the frontend
 * reads it.
 */
export function appTabUrl(name: string, vitePort: number, address: LocalAddress): string {
	const url = new URL(appOrigin(name, vitePort))
	url.hash = `local=${encodeURIComponent(`http://127.0.0.1:${address.port}/${address.secret}`)}`
	return url.href
}

/** The stack file, or `undefined` before any fixture was applied. */
export function readStackShape(path: string): StackShape | undefined {
	if (!NodeFS.existsSync(path)) return undefined
	let value: unknown
	try {
		value = JSON.parse(NodeFS.readFileSync(path, 'utf8'))
	} catch (error) {
		throw new DevRunnerError(`Could not read ${path}: ${String(error)}`)
	}
	if (
		!isRecord(value) ||
		!Array.isArray(value.apps) ||
		!value.apps.every((app) => isRecord(app) && typeof app.name === 'string') ||
		typeof value.cores !== 'number' ||
		typeof value.id !== 'string'
	) {
		throw new DevRunnerError(`${path} is not a stack file. Apply a fixture to write it again.`)
	}
	return {
		apps: value.apps as StackShape['apps'],
		cores: value.cores,
		id: value.id,
		fixture: typeof value.fixture === 'string' ? value.fixture : undefined,
	}
}

async function main(): Promise<void> {
	const paths = resolveWorktreePaths()
	const [command, ...commandArgs] = process.argv.slice(2)
	if (command === 'fixture') {
		if (commandArgs.length > 1) throw new DevRunnerError('fixture takes one name or file.')
		return applyFixture(paths, commandArgs[0] ?? DEFAULT_FIXTURE)
	}
	if (command === 'reset') {
		if (commandArgs.length > 0) throw new DevRunnerError('reset takes nothing.')
		return applyFixture(paths, readStackShape(paths.stack)?.fixture ?? DEFAULT_FIXTURE)
	}
	if (command === 'down') return down(paths)
	if (command === 'status') {
		if (commandArgs.some((arg) => arg !== '--wait')) {
			throw new DevRunnerError('status takes only --wait.')
		}
		const status = commandArgs.includes('--wait')
			? await Effect.runPromise(waitUntilReady(paths.data))
			: Option.getOrUndefined(
					await Effect.runPromise(Effect.option(withRunner(paths.data, current))),
				)
		if (!status) runnerLog('info', NOT_RUNNING)
		if (!status || !printStatus(paths, status)) process.exitCode = 1
		return
	}
	if (command === 'stop' || command === 'rs' || command === 'app') {
		return sendProgramCommand(paths, command, commandArgs)
	}
	if (command === 'rebuild') return rebuild(paths)
	if (command === 'tab') {
		return openTabs(await Effect.runPromise(withRunner(paths.data, current)), commandArgs[0])
	}
	if (command === 'approve') return approve(paths, commandArgs)
	if (command === 'shell') return openShell(paths)
	if (command === 'logs') return openLogs(paths)
	if (command === 'build') return buildPrograms(paths, commandArgs)
	if (command === 'test') return testCrates(paths, commandArgs)
	if (command === 'clippy') return clippyCrates(paths, commandArgs)
	if (command === 'gen-ts') return generateTypeScript(paths, commandArgs)
	if (command === 'open') return openTerminal(paths, commandArgs)
	if (command !== 'dev') {
		throw new DevRunnerError(
			`Unknown command ${command ?? ''}. Expected dev, open, fixture, reset, status, app, stop, rs, rebuild, tab, approve, shell, logs, down, build, test, clippy or gen-ts.`,
		)
	}
	return dev(paths, parseInput(commandArgs))
}

/** `dev`: runs the stack in this process until it ends. See runner.ts. */
async function dev(paths: WorktreePaths, input: RunnerInput): Promise<void> {
	const live = await Effect.runPromise(Effect.option(withRunner(paths.data, current)))
	const pid = Option.getOrUndefined(live)?.pid ?? readRunner(paths)?.pid
	if (pid) {
		throw new DevRunnerError(
			`Already running as PID ${pid}. Apply a fixture to it with vp run fixture <name>, or stop it with vp run down.`,
		)
	}
	logToFile(paths)
	const { offset: startOffset, source } = resolveStartOffset({
		devInstance: process.env.DEV_INSTANCE,
		explicitOffset: process.env.PORT_OFFSET,
		primaryPath: paths.primary,
		worktreePath: paths.worktree,
	})
	const selectedOffset = await findFirstAvailableOffset({ startOffset })
	const ports = portsForOffset(selectedOffset)
	const branch = currentBranch(paths.worktree)
	const env = createRuntimeEnvironment({ baseEnv: readSharedEnv(paths), ports })
	const saved = readStackShape(paths.stack)
	// A checkout with no data yet gets the default fixture. The stack waits for the fixture.
	const fixture = input.held ? undefined : (input.fixture ?? (saved ? undefined : DEFAULT_FIXTURE))
	const secretPath = NodePath.join(paths.data, 'backend', 'dev-secret')
	NodeFS.mkdirSync(NodePath.dirname(secretPath), { recursive: true })
	if (!NodeFS.existsSync(secretPath))
		NodeFS.writeFileSync(secretPath, NodeCrypto.randomBytes(32).toString('hex'), { mode: 0o600 })
	env.LOCAL_DEV_SECRET = NodeFS.readFileSync(secretPath, 'utf8').trim()
	prepareLocalBackend(paths, env)
	// A fixture brings the backend's database with it.
	const started = input.held || fixture ? undefined : saved
	if (started) migrateLocalBackend(paths, env)
	const shared = createSharedSpecs({ env, paths, ports })
	printPlan({ branch, paths, ports, shape: started, source, specs: shared })

	const socket = socketPath(paths.data)
	// Where the socket is a file, a runner killed outright leaves it behind, and nothing answers it.
	if (process.platform !== 'win32') NodeFS.rmSync(socket, { force: true })
	const runner = run(
		{
			mode: input.mode,
			apps: input.apps,
			hideWindows: input.hideWindows,
			held: input.held,
			shared,
			started,
			fixture,
			input: terminalInput,
			status: {
				pid: process.pid,
				branch,
				dataDir: paths.data,
				starting: true,
				ready: false,
				ports,
				programs: Object.fromEntries(shared.map((spec) => [spec.label, 'stopped' as const])),
				apps: [],
				cores: [],
				source,
				urls: {
					backend: `http://127.0.0.1:${ports.backend}`,
					app: `http://localhost:${ports.app}`,
				},
			},
		},
		socket,
	).pipe(
		Effect.provide(launcherLayer({ branch, env, input, paths, ports })),
		Effect.provide(Logger.layer([runnerLogger])),
	)
	const fiber = Effect.runFork(runner)
	let signalled: number | undefined
	for (const [signal, code] of [
		['SIGINT', 130],
		['SIGTERM', 143],
		['SIGHUP', 129],
	] as const) {
		process.once(signal, () => {
			signalled = code
			Effect.runFork(Fiber.interrupt(fiber))
		})
	}
	const exit = await Effect.runPromise(Fiber.await(fiber))
	if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
		runnerLog('error', Cause.pretty(exit.cause))
	}
	process.exitCode = signalled ?? (Exit.isSuccess(exit) ? exit.value : 1)
}

/** Prints the runner's log through `runnerLog`. */
const runnerLogger = Logger.make(({ logLevel, message }) =>
	runnerLog(
		logLevel === 'Error' || logLevel === 'Fatal'
			? 'error'
			: logLevel === 'Warn'
				? 'warning'
				: 'info',
		(Array.isArray(message) ? message : [message]).map(String).join(' '),
	),
)

/** Lines typed into the runner's terminal. */
const terminalInput = Stream.callback<string>((queue) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const lines = NodeReadline.createInterface({ input: process.stdin })
			lines.on('line', (line) => Queue.offerUnsafe(queue, line))
			return lines
		}),
		(lines) => Effect.sync(() => lines.close()),
	),
)

/** What the runner does on this machine: builds, runs and asks the checkout's programs. */
function launcherLayer(setup: {
	readonly branch: string
	readonly env: NodeJS.ProcessEnv
	readonly input: RunnerInput
	readonly paths: WorktreePaths
	readonly ports: DevPorts
}) {
	const { branch, env, input, paths, ports } = setup
	return Layer.effect(
		Launcher,
		Effect.gen(function* () {
			const builds = new Set<NodeChildProcess.ChildProcess>()
			const children = new Set<NodeChildProcess.ChildProcess>()
			let stopping = false
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					stopping = true
					for (const child of [...builds, ...children]) stopChild(child)
				}),
			)
			const started = processStarted(process.pid)
			const failure = (error: unknown) =>
				new LaunchError({ message: error instanceof Error ? error.message : String(error) })
			/** Runs another runner command beside this one, its output in this log. Not waited for. */
			const alongside = (args: ReadonlyArray<string>) => void runSelf(paths, args, children)
			return Launcher.of({
				prepare: Effect.promise(() =>
					ensureProgram(
						paths.worktree,
						{ env, label: 'build' },
						programsBuild(paths, env),
						builds,
						() => stopping,
					),
				).pipe(Effect.map(Boolean)),
				build: (spec) =>
					Effect.promise(async () => {
						const program = spec.program
						const built =
							program &&
							(await ensureProgram(paths.worktree, spec, program.build, builds, () => stopping))
						return built && program
							? Option.some(NodePath.join(built, program.file))
							: Option.none()
					}),
				spawn: (spec, program) =>
					Effect.acquireRelease(
						Effect.sync(() => spawnProcess(paths.worktree, spec, program)),
						(running) =>
							Effect.promise(() => {
								stopChild(running.child)
								return running.done.catch(() => 1)
							}),
					).pipe(
						Effect.map((running) => ({
							exit: Effect.promise(() =>
								running.done.catch((error: unknown) => {
									runnerLog(
										'error',
										`${spec.label} failed: ${error instanceof Error ? error.message : String(error)}`,
									)
									return 1
								}),
							),
							write: (line: string) => {
								if (running.child.stdin?.writable) running.child.stdin.write(`${line}\n`)
							},
						})),
					),
				answers: (label, status) => Effect.promise(() => programAnswers(label, status)),
				pageLoads: (status) =>
					Effect.tryPromise({
						try: () => appPageLoads(status.urls.app),
						catch: (error) =>
							error instanceof PageError ? error : new PageError({ message: String(error) }),
					}),
				readStack: Effect.try({ try: () => readStackShape(paths.stack), catch: failure }),
				layout: (shape, hidden) =>
					Effect.tryPromise({
						try: async () => {
							const appAddresses = await appLocalAddresses(
								paths.data,
								shape.apps.map(({ name }) => name),
							)
							const corePorts =
								shape.cores === 0 ? [] : [ports.core, ...(await pickFreePorts(shape.cores - 1))]
							const specs = createStackSpecs({
								appAddresses,
								branch,
								corePorts,
								env,
								hidden,
								paths,
								ports,
								shape,
							})
							const apps = shape.apps.map(({ name }, index) => ({
								dataDir: appDataPath(paths, index + 1),
								index: index + 1,
								name,
								tabUrl: appTabUrl(name, ports.app, appAddresses[index]!),
							}))
							const cores = corePorts.map((port, index) => ({
								dataDir: coreDataPath(paths, index + 1),
								index: index + 1,
								url: `https://127.0.0.1:${port}`,
							}))
							for (const { dataDir } of [...apps, ...cores]) {
								NodeFS.mkdirSync(dataDir, { recursive: true })
							}
							return { specs, apps, cores }
						},
						catch: failure,
					}),
				addApp: (status, hidden) =>
					Effect.tryPromise({
						try: async () => {
							const shape = readStackShape(paths.stack)
							if (!shape) {
								throw new DevRunnerError(
									'Apply a fixture first: there is no stack to add an App to.',
								)
							}
							const taken = new Set(shape.apps.map((app) => app.name))
							const name =
								NEW_ACCOUNTS.find((name) => !taken.has(name)) ?? `user${shape.apps.length + 1}`
							const next: StackShape = { ...shape, apps: [...shape.apps, { name }] }
							const index = next.apps.length
							// Only the new App's: checking a running App's port finds it taken and moves its tab.
							const [address] = await appLocalAddresses(paths.data, [name])
							const spec = createStackSpecs({
								// Only the new App's spec is kept, so the others' addresses do not matter.
								appAddresses: next.apps.map(() => address!),
								branch,
								corePorts: status.cores.map((core) => Number(new URL(core.url).port)),
								env,
								hidden,
								paths,
								ports,
								shape: next,
							}).find((spec) => spec.label === `app:${index}`)!
							const dataDir = appDataPath(paths, index)
							NodeFS.mkdirSync(dataDir, { recursive: true })
							;(await import(fixturesSource(paths, 'downloads.ts'))).fillGameFiles(
								paths.primary,
								'app',
								dataDir,
							)
							// Only now: an App that could not be prepared is not kept for later starts.
							NodeFS.writeFileSync(paths.stack, `${JSON.stringify(next, null, '\t')}\n`)
							return {
								spec,
								app: { dataDir, index, name, tabUrl: appTabUrl(name, ports.app, address!) },
							}
						},
						catch: failure,
					}),
				applyFirstFixture: (name) =>
					Effect.promise(() =>
						runSelf(paths, ['fixture', name], children, {
							...process.env,
							[FIRST_APPLY]: String(process.pid),
						}),
					),
				welcome: (status, ms) =>
					Effect.promise(async () => {
						if (ms !== undefined) {
							recordTiming(paths.primary, {
								kind: 'dev',
								worktree: paths.worktree,
								result: 'ok',
								ms: { total: Math.round(ms) },
							})
						}
						printStatus(paths, status)
						if (input.openTabs) openTabs(status)
						if (input.hideWindows) return
						runnerLog('info', `Type here: ${COCKPIT_COMMANDS}. help for more.`)
						// The Core's CLI, in a terminal of its own: a key like Ctrl+C there must not reach this one.
						if (input.mode !== 'app' && status.cores.length > 0) {
							await openShell(paths).catch((error: unknown) =>
								runnerLog('warning', error instanceof Error ? error.message : String(error)),
							)
						}
					}),
				command: (line, status) =>
					Effect.promise(async () => {
						const [verb, ...args] = line.split(/\s+/)
						try {
							if (verb === 'tab' && args.length <= 1) openTabs(status, args[0])
							else if (verb === 'fixture' && args.length === 1) alongside(['fixture', args[0]!])
							else if (verb === 'reset' && args.length === 0) alongside(['reset'])
							else if (verb === 'approve') alongside(['approve', ...args])
							else if (verb === 'shell' && args.length === 0) await openShell(paths)
							else if (verb === 'logs' && args.length === 0) await openLogs(paths)
							else if (verb === 'status' && args.length === 0) printStatus(paths, status)
							else return false
						} catch (error) {
							runnerLog('warning', error instanceof Error ? error.message : String(error))
						}
						return true
					}),
				save: (status, stopped) =>
					Effect.sync(() =>
						writeRuntimeFile(paths, stopped ? stoppedRuntime(status) : { ...status, started }),
					),
			})
		}),
	)
}

/**
 * Runs another command of this script in a child the runner stops when it stops, its output in
 * the runner's own, so the dev log has it too. Resolves with its exit code.
 */
function runSelf(
	paths: WorktreePaths,
	args: ReadonlyArray<string>,
	children: Set<NodeChildProcess.ChildProcess>,
	env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
	const child = NodeChildProcess.spawn(
		process.execPath,
		[NodeURL.fileURLToPath(import.meta.url), ...args],
		{ cwd: paths.worktree, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
	)
	child.stdout.on('data', (chunk: Buffer) => process.stdout.write(chunk))
	child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk))
	children.add(child)
	return new Promise((resolve) => {
		child.once('error', () => resolve(1))
		child.once('close', (code) => {
			children.delete(child)
			resolve(code ?? 1)
		})
	})
}

/**
 * `dev [app|core] [fixture] [--apps <count|all>] [--hide-windows] [--open-tabs]`, plus `--held`
 * for a command that seeds the stack itself. With windows shown one App runs; hidden, all of them.
 */
export function parseInput(args: ReadonlyArray<string>): RunnerInput {
	const rest = [...args]
	const appsAt = rest.indexOf('--apps')
	let apps: number | undefined
	if (appsAt !== -1) {
		const [, value] = rest.splice(appsAt, 2)
		apps = value === 'all' ? Infinity : Number(value)
		if (!value || !(apps === Infinity || (Number.isInteger(apps) && apps >= 0))) {
			throw new DevRunnerError('--apps takes a count or all.')
		}
	}
	const unknown = rest.find((arg) => arg.startsWith('--') && !RUNNER_FLAGS.includes(arg))
	if (unknown) throw new DevRunnerError(`Unknown option ${unknown}.`)
	const words = rest.filter((arg) => !arg.startsWith('--'))
	const mode = MODES.find((mode) => mode === words[0]) ?? 'all'
	const fixtures = mode === 'all' ? words : words.slice(1)
	if (fixtures.length > 1) throw new DevRunnerError('dev takes one fixture name or file.')
	const held = rest.includes('--held')
	if (held && fixtures.length > 0) throw new DevRunnerError('A held stack takes no fixture.')
	const hideWindows = rest.includes('--hide-windows')
	return {
		fixture: fixtures[0],
		held,
		hideWindows,
		openTabs: rest.includes('--open-tabs'),
		mode,
		apps: apps ?? (hideWindows ? Infinity : 1),
	}
}

/**
 * Opens the tab of each App that runs, or of the one named, with the frontend that serves it, in
 * the default browser.
 */
function openTabs(runtime: Status, name?: string): void {
	if (runtime.programs['app-frontend'] !== 'running') {
		runnerLog('warning', 'The App frontend is not running, so no tab can open.')
		return
	}
	const apps = runtime.apps.filter(
		(app) =>
			runtime.programs[`app:${app.index}`] === 'running' &&
			(name === undefined || [app.name, String(app.index), `app:${app.index}`].includes(name)),
	)
	if (apps.length === 0) runnerLog('warning', `No running App is named ${name ?? 'anything'}.`)
	for (const { tabUrl } of apps) {
		if (!tabUrl) continue
		// Quoted for cmd: the `#local=` fragment holds `=` and percent escapes.
		const [command, args] =
			process.platform === 'win32'
				? ['cmd', ['/d', '/s', '/c', `start "" "${tabUrl}"`]]
				: [process.platform === 'darwin' ? 'open' : 'xdg-open', [tabUrl]]
		NodeChildProcess.spawn(command, args, { stdio: 'ignore', windowsVerbatimArguments: true })
			.once('error', (error) => runnerLog('warning', `Could not open ${tabUrl}: ${error.message}`))
			.unref()
	}
}

/** `open [mode] [fixture] [options]`: `vp run dev` with them in a terminal the developer owns. */
async function openTerminal(paths: WorktreePaths, args: ReadonlyArray<string>): Promise<void> {
	parseInput(args)
	const { command } = terminalCommand(paths.worktree, args, process.platform)
	await openWindow(paths, {
		title: 'amberite dev',
		windows: `cmd /k ${command}`,
		posix: command,
		instead: `run ${command}`,
	})
	runnerLog('info', `Opened a terminal running ${command}.`)
}

/**
 * `shell`: a terminal whose `copal` is this stack's, beside its first Core. It is PowerShell,
 * which every Windows has, with the dev commands of `scripts/dev-shell.ps1`.
 */
async function openShell(paths: WorktreePaths): Promise<void> {
	const script = NodePath.join(paths.worktree, 'scripts', 'dev-shell.ps1')
	const powershell =
		findProgram('pwsh') ?? (process.platform === 'win32' ? 'powershell' : undefined)
	if (!powershell) {
		runnerLog('warning', 'The dev shell needs PowerShell (pwsh), which is not installed.')
		return
	}
	const args = ['-NoLogo', '-NoExit', '-File', script, paths.worktree]
	await openWindow(paths, {
		title: 'copal dev',
		// Quoted whole for `start` and Windows Terminal, which split on spaces and cmd's `&|<>^`.
		windows: [powershell, '-ExecutionPolicy', 'Bypass', ...args].map((arg) => `"${arg}"`).join(' '),
		posix: [powershell, ...args].map(posixQuote).join(' '),
		instead: `run ${powershell} ${args.join(' ')}`,
	})
}

/** `logs`: a terminal that follows the dev log. */
async function openLogs(paths: WorktreePaths): Promise<void> {
	const log = devLogPath(paths.data)
	await openWindow(paths, {
		title: 'amberite logs',
		windows: `powershell -NoLogo -NoProfile -NoExit -Command "Get-Content -Wait -Tail 200 -LiteralPath '${log.replaceAll("'", "''")}'"`,
		posix: `tail -n 200 -f ${posixQuote(log)}`,
		instead: `follow ${log}`,
	})
}

/**
 * Opens a terminal running a command, owned by the developer rather than by this process. On
 * Windows it is a tab of Windows Terminal when that is installed, made through WMI: a child of
 * `vp run` stays in its job and would close with it.
 */
async function openWindow(
	paths: WorktreePaths,
	input: {
		readonly title: string
		/** The command line on Windows. */
		readonly windows: string
		/** The `sh` command elsewhere. */
		readonly posix: string
		/** What to do by hand when no terminal opens. */
		readonly instead: string
	},
): Promise<void> {
	let opened: boolean
	if (process.platform === 'win32') {
		// Through `start`: WMI cannot run an app execution alias, which is how the Store installs
		// Windows Terminal and pwsh, and a program `start` cannot find shows a dialog, so look first.
		const terminal = findProgram('wt')
		const commandLine = terminal
			? // `-w 0` is the window this runs in, or the last one used.
				`cmd /d /c start "" "${terminal}" -w 0 new-tab --title "${input.title}" -d "${paths.worktree}" ${input.windows}`
			: `cmd /d /c start "${input.title}" ${input.windows}`
		const quote = (value: string) => `'${value.replaceAll("'", "''")}'`
		const script = [
			'$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}',
			`$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -ErrorAction Stop -Arguments @{CommandLine=${quote(commandLine)}; CurrentDirectory=${quote(paths.worktree)}; ProcessStartupInformation=$s}`,
			'exit $r.ReturnValue',
		].join('; ')
		opened =
			NodeChildProcess.spawnSync('powershell', ['-NoProfile', '-Command', script], {
				stdio: 'inherit',
				windowsHide: true,
			}).status === 0
	} else if (process.platform === 'darwin') {
		const result = NodeChildProcess.spawnSync('osascript', [
			'-e',
			`tell application "Terminal" to do script ${JSON.stringify(`cd ${posixQuote(paths.worktree)} && ${input.posix}`)}`,
			'-e',
			'tell application "Terminal" to activate',
		])
		opened = result.status === 0
	} else {
		// Debian's alternative for the default terminal. It may stay running, so it is not waited for.
		const terminal = NodeChildProcess.spawn(
			'x-terminal-emulator',
			['-e', 'sh', '-c', `cd ${posixQuote(paths.worktree)} && ${input.posix}; exec "$SHELL"`],
			{ detached: true, stdio: 'ignore' },
		)
		opened = await new Promise<boolean>((resolve) => {
			terminal.once('error', () => resolve(false))
			terminal.once('spawn', () => resolve(true))
		})
		terminal.unref()
	}
	if (!opened) {
		throw new DevRunnerError(
			`Could not open a terminal. Open one in ${paths.worktree} and ${input.instead}.`,
		)
	}
}

/** Where a program on PATH is, or `undefined` when there is none. */
function findProgram(name: string): string | undefined {
	const result = NodeChildProcess.spawnSync(
		process.platform === 'win32' ? 'where.exe' : 'which',
		[name],
		{
			encoding: 'utf8',
			windowsHide: true,
		},
	)
	return result.status === 0 ? result.stdout.split(/\r?\n/)[0]?.trim() || undefined : undefined
}

function posixQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`
}

/** The `vp run dev` line a new terminal runs, quoted for its shell so a path with spaces stays one argument. */
export function terminalCommand(
	worktree: string,
	args: ReadonlyArray<string>,
	platform: NodeJS.Platform,
) {
	const quote =
		platform === 'win32'
			? (value: string) => (/[\s&|<>^]/.test(value) ? `"${value}"` : value)
			: posixQuote
	const command = ['vp', 'run', 'dev', ...args.map(quote)].join(' ')
	return { command, shell: `cd ${quote(worktree)} && ${command}` }
}

/** Copies everything the runner and its programs print to `.data/dev.log`, for other commands to point at. */
function logToFile(paths: WorktreePaths): void {
	NodeFS.mkdirSync(paths.data, { recursive: true })
	let log: number | undefined = NodeFS.openSync(devLogPath(paths.data), 'w')
	for (const stream of [process.stdout, process.stderr]) {
		const write = stream.write
		stream.write = function (this: NodeJS.WriteStream, chunk: string | Uint8Array) {
			// A throw here would end the runner before it stops its programs, so the copy is dropped.
			try {
				if (log !== undefined) {
					NodeFS.writeSync(log, typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
				}
			} catch {
				log = undefined
			}
			return Reflect.apply(write, this, arguments)
		} as typeof stream.write
	}
}

export function resolveWorktreePaths(): WorktreePaths {
	const worktree = git(['rev-parse', '--show-toplevel'], process.cwd())
	const worktreeList = git(['worktree', 'list', '--porcelain'], worktree)
	const primary =
		worktreeList
			.split(/\r?\n/)
			.find((line) => line.startsWith('worktree '))
			?.slice('worktree '.length) ?? worktree
	const data = NodePath.join(worktree, '.data')

	return {
		appsData: NodePath.join(data, 'apps'),
		coresData: NodePath.join(data, 'cores'),
		data,
		primary: NodePath.resolve(primary),
		runtime: NodePath.join(data, 'runtime.json'),
		stack: NodePath.join(data, 'stack.json'),
		worktree: NodePath.resolve(worktree),
	}
}

/** Settings from the env files, overridden by the environment. */
function readSharedEnv(paths: WorktreePaths): NodeJS.ProcessEnv {
	return {
		...readEnv(NodePath.join(paths.worktree, 'packages', 'engine', '.env.prod')),
		...readEnv(NodePath.join(paths.worktree, 'packages', 'engine', '.env')),
		...readEnv(NodePath.join(paths.primary, '.env.local')),
		...readEnv(NodePath.join(paths.primary, 'apps', 'core', '.env.local')),
		...readEnv(NodePath.join(paths.worktree, '.env.local')),
		// Cores read server profiles from this checkout, so a change to them needs no push.
		AMBERITE_SERVER_META_URL: NodePath.join(paths.worktree, 'meta') + NodePath.sep,
		...process.env,
	}
}

/**
 * `build [--clippy <crate>]... [--test <crate>]...`: compiles the App and Core for this checkout's current Rust without
 * starting anything, so a later `dev` finds them ready. `dev` runs it before it starts the Cores and Apps.
 * With `--clippy` and `--test`, the crates are linted and then tested after it, failed or not. `--artifact` alone builds nothing
 * and prints the name CI keeps this build's programs under.
 */
async function buildPrograms(paths: WorktreePaths, args: ReadonlyArray<string>): Promise<void> {
	if (args.length === 1 && args[0] === '--artifact') return buildProgramsOnce(paths, true)
	const named = (flag: string) =>
		args.filter((_, index) => index % 2 === 1 && args[index - 1] === flag)
	if (
		args.length % 2 === 1 ||
		args.some((arg, index) => index % 2 === 0 && arg !== '--clippy' && arg !== '--test')
	) {
		throw new DevRunnerError('build takes only `--clippy <crate>` and `--test <crate>` pairs.')
	}
	await buildProgramsOnce(paths)
	// One after the other: they share this checkout's build output.
	const linted = named('--clippy')
	if (linted.length > 0) await clippyCrates(paths, [...linted, '--test', ...named('--test')])
	else if (named('--test').length > 0) await testCrates(paths, named('--test'))
}

async function buildProgramsOnce(paths: WorktreePaths, nameOnly = false): Promise<void> {
	const ports = portsForOffset(0)
	const specs = createStackSpecs({
		// Only the builds are used, so no App ever gets this address.
		appAddresses: [{ port: 0, secret: '' }],
		branch: currentBranch(paths.worktree),
		corePorts: [ports.core],
		env: createRuntimeEnvironment({ baseEnv: readSharedEnv(paths), ports }),
		hidden: () => true,
		paths,
		ports,
		shape: { apps: [{ name: 'alice' }], cores: 1, id: 'build' },
	})
	const spec = specs.find((candidate) => candidate.program)!
	if (nameOnly) {
		console.log(programsArtifact(programKey(paths.worktree, spec.program!.build)))
		return
	}
	if (!(await ensureProgram(paths.worktree, spec, spec.program!.build, new Set(), () => false))) {
		process.exitCode = 1
	}
}

/** `test <crate>...`: one `cargo test` of the crates in this checkout's build output. */
async function testCrates(paths: WorktreePaths, crates: ReadonlyArray<string>): Promise<void> {
	const known = new Set([...localCrates(paths.worktree).values()].map((crate) => crate.name))
	const unknown = crates.filter((crate) => !known.has(crate))
	if (crates.length === 0) throw new DevRunnerError('test needs the Cargo package names to test.')
	if (unknown.length > 0) {
		throw new DevRunnerError(`No workspace crate is named ${unknown.join(', ')}.`)
	}
	// As in CI, the env files reach the tests only through the engine's compiled settings.
	const env = { ...process.env, SQLX_OFFLINE: 'true' }
	const build = testBuild(paths, readSharedEnv(paths), crates)
	if (!(await runTests(paths, env, crates, build))) process.exitCode = 1
}

/**
 * `clippy [crate...] [--test <crate>...]`: Clippy over the crates and their tests, or the whole
 * workspace, with warnings as errors as in CI, in this checkout's build output. The crates after
 * `--test` are tested after it, failed or not.
 */
async function clippyCrates(paths: WorktreePaths, args: ReadonlyArray<string>): Promise<void> {
	const split = args.indexOf('--test')
	const crates = split < 0 ? args : args.slice(0, split)
	const tests = split < 0 ? [] : args.slice(split + 1)
	const known = new Set([...localCrates(paths.worktree).values()].map((crate) => crate.name))
	const unknown = crates.filter((crate) => !known.has(crate))
	if (unknown.length > 0) {
		throw new DevRunnerError(`No workspace crate is named ${unknown.join(', ')}.`)
	}
	// Tauri only checks that the frontend build folder exists.
	NodeFS.mkdirSync(NodePath.join(paths.worktree, 'apps', 'app-ui', 'dist'), {
		recursive: true,
	})
	const spec = { env: { ...process.env, SQLX_OFFLINE: 'true' }, label: 'clippy' }
	const packages = crates.length === 0 ? ['--workspace'] : crates.flatMap((c) => ['--package', c])
	const lint = ['clippy', '--locked', ...packages, '--all-targets', '--', '-D', 'warnings']
	const build = programsBuild(paths, readSharedEnv(paths))
	if (!(await runCargo(spec, build, new Set(), lint))) process.exitCode = 1
	if (tests.length > 0) await testCrates(paths, tests)
}

/**
 * `gen-ts [--check]`: writes the TypeScript the Rust crates generate, by running only their
 * `ts_is_up_to_date` tests, so it does not wait on the rest passing. Later crates import the
 * earlier ones' files, hence the order. `--check` only compares.
 */
async function generateTypeScript(
	paths: WorktreePaths,
	args: ReadonlyArray<string>,
): Promise<void> {
	if (args.some((arg) => arg !== '--check')) throw new DevRunnerError('gen-ts takes only --check.')
	const check = args.includes('--check')
	const { WRITE_TS: _, ...shell } = process.env
	const env = { ...shell, SQLX_OFFLINE: 'true', ...(check ? {} : { WRITE_TS: '1' }) }
	for (const crate of ['contracts', 'engine', 'amberite-app']) {
		const build = testBuild(paths, readSharedEnv(paths), [crate])
		if (!(await runTests(paths, env, [crate], build, ['ts_is_up_to_date']))) {
			process.exitCode = 1
			if (!check) return
		}
	}
}

export function testBuild(
	paths: WorktreePaths,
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
		// The programs' packages and features, so every crate the tests do not test is the one the
		// programs compiled. Target flags then pick only the tested crates' tests. Their own default
		// features come back on, except the App's, which the programs leave off.
		cargoArgs: [
			'test',
			'--locked',
			...PROGRAM_PACKAGES,
			...crates.flatMap((crate) => (PROGRAM_PACKAGES.includes(crate) ? [] : ['--package', crate])),
			...DEV_FEATURES,
			...tested.flatMap((crate) =>
				crate.features.includes('default') && crate.name !== 'amberite-app'
					? ['--features', `${crate.name}/default`]
					: [],
			),
			// Cargo takes `--lib` once, for every selected package.
			...(targets.includes('--lib') ? ['--lib'] : []),
			...targets.filter((target) => target !== '--lib'),
		],
		inputs: [
			...new Set([
				...crates.flatMap((crate) => workspaceInputs(paths, crate, { tests: true })),
				...crates.flatMap((crate) =>
					crate === 'copal' || crate === 'amberite-app' ? programInputs(paths, crate) : [],
				),
			]),
		],
	}
}

/** Whether the crates' tests compiled and passed. `filter` names the tests to run, all when empty. */
async function runTests(
	paths: WorktreePaths,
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
		runnerLog('info', `${spec.label} passed already with these inputs (${passKey(key)})`)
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
				runnerLog(
					'warning',
					`${spec.label} passed, but the pass was not recorded: ${String(error)}`,
				)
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

/** The programs every stack runs beside its Cores and Apps. */
export function createSharedSpecs(input: {
	readonly env: NodeJS.ProcessEnv
	readonly paths: WorktreePaths
	readonly ports: DevPorts
}): ReadonlyArray<ProcessSpec> {
	const backend = NodePath.join(input.paths.worktree, 'apps', 'backend')
	return [
		{
			args: [
				'exec',
				'wrangler',
				'dev',
				'--config',
				writeLocalWranglerConfig(backend),
				'--local',
				'--ip',
				'127.0.0.1',
				'--port',
				String(input.ports.backend),
				'--persist-to',
				NodePath.join(input.paths.data, 'backend'),
				'--env-file',
				NodePath.join(input.paths.data, 'backend', '.dev.vars'),
				'--assets',
				NodePath.join(input.paths.data, 'backend', 'assets'),
			],
			cwd: backend,
			env: input.env,
			label: 'backend',
		},
		{
			args: ['dev', '--port', String(input.ports.app), '--strictPort'],
			cwd: NodePath.join(input.paths.worktree, 'apps', 'app-ui'),
			env: input.env,
			label: 'app-frontend',
		},
		// Writes the Modrinth crates' TypeScript packages again when their Rust changes.
		{
			args: ['exec', 'rsfx-codegen', 'rust', '--watch'],
			cwd: NodePath.join(input.paths.worktree, 'packages', 'contracts'),
			env: input.env,
			label: 'codegen',
		},
	]
}

/** One program per Core and per App of `shape`, the Cores first. */
export function createStackSpecs(input: {
	/** One per App, in the stack's order. */
	readonly appAddresses: ReadonlyArray<LocalAddress>
	readonly branch: string
	/** One per Core, in the stack's order. */
	readonly corePorts: ReadonlyArray<number>
	readonly env: NodeJS.ProcessEnv
	/** Whether an App's window stays hidden, asked each time it starts. */
	readonly hidden: (label: string) => boolean
	readonly paths: WorktreePaths
	readonly ports: DevPorts
	readonly shape: StackShape
}): ReadonlyArray<ProcessSpec> {
	let programs: ProgramBuild | undefined
	const program = (name: 'copal' | 'amberite-app') => ({
		build: (programs ??= programsBuild(input.paths, input.env)),
		file: programFile(name),
	})
	const coreDir = NodePath.join(input.paths.worktree, 'apps', 'core')
	const cores = input.corePorts.slice(0, input.shape.cores).map((port, index) => ({
		args: ['run'],
		program: program('copal'),
		cwd: coreDir,
		env: {
			...input.env,
			ALLOWED_ORIGIN: `http://localhost:${input.ports.app}`,
			BIND_HOST: '127.0.0.1',
			CORE_DATA_DIR: coreDataPath(input.paths, index + 1),
			PORT: String(port),
		},
		label: `core:${index + 1}`,
	}))
	const apps = input.shape.apps.map(({ name }, index) => {
		const dataDir = appDataPath(input.paths, index + 1)
		const address = input.appAddresses[index]!
		// Everything that differs between runs reaches the App here, so one build serves them all.
		const appDevConfig = {
			backendUrl: `http://127.0.0.1:${input.ports.backend}`,
			authMode: 'dev',
			branch: input.branch,
			credentialNamespace: `${input.branch}:app:${index + 1}`,
			dataDir,
			// Each App hands its dev secret to the tabs on its own host.
			devUrl: appOrigin(name, input.ports.app),
			localPort: address.port,
			localSecret: address.secret,
			title: `Modrinth ${name} - ${input.branch}`,
			username: name,
		}
		const label = `app:${index + 1}`
		return {
			// Read as the App starts: its window shows once the person has asked for it.
			get args() {
				const config = { ...appDevConfig, hideWindow: input.hidden(label) }
				return ['--amberite-dev-config', JSON.stringify(config)]
			},
			program: program('amberite-app'),
			cwd: NodePath.join(input.paths.worktree, 'apps', 'app'),
			env: {
				...input.env,
				RUST_LOG: 'engine=warn,amberite_app=warn,webview=off',
				AMBERITE_CONFIG_DIR: dataDir,
				WEBVIEW2_USER_DATA_FOLDER: NodePath.join(dataDir, 'webview2'),
			},
			label,
		}
	})
	return [...cores, ...apps]
}

const PROGRAM_PACKAGES = ['--package', 'amberite-app', '--package', 'copal']
/**
 * Every dev build generates TypeScript, as the tests need, so the engine and contracts compile
 * once for the programs and their tests. With it off in one, Cargo compiles a second copy.
 */
const DEV_FEATURES = ['--no-default-features', '--features', 'amberite-app/export-ts']

/**
 * The App and Core, in one Cargo run. Built apart, Cargo picks dependency features for each on its
 * own and compiles about 250 crates twice, the engine and contracts among them.
 */
function programsBuild(paths: WorktreePaths, env: NodeJS.ProcessEnv): ProgramBuild {
	const appDir = NodePath.join(paths.worktree, 'apps', 'app')
	const engine = engineBuildSettings(paths, env)
	return {
		// What `tauri dev` ran. Without `custom-protocol` the App loads its frontend from devUrl.
		// Core has no default features.
		// `--examples` builds none, but turns on what dev-dependencies add to features, as a test
		// run does, so tests compile no second copy of anything the programs use.
		cargoArgs: ['build', ...PROGRAM_PACKAGES, ...DEV_FEATURES, '--bins', '--examples'],
		cwd: paths.worktree,
		env: {
			...engine.env,
			TAURI_CONFIG: JSON.stringify(
				JSON.parse(NodeFS.readFileSync(NodePath.join(appDir, 'tauri-local.conf.json'), 'utf8')),
			),
		},
		ignoredInputs: engine.ignoredInputs,
		inputs: [
			...new Set([...programInputs(paths, 'amberite-app'), ...programInputs(paths, 'copal')]),
		],
		programs: [programFile('amberite-app'), programFile('copal')],
		...workspaceBuildDirs(paths),
	}
}

/**
 * The engine's build passes these to the compiler: from its `.env`, or from the environment when
 * that file is missing. Every program that may build the engine takes them.
 */
function engineBuildSettings(
	paths: WorktreePaths,
	env: NodeJS.ProcessEnv,
): Pick<ProgramBuild, 'env' | 'ignoredInputs'> {
	const engineDir = NodePath.join(paths.worktree, 'packages', 'engine')
	const names = Object.keys({
		...readEnv(NodePath.join(engineDir, '.env.prod')),
		...readEnv(NodePath.join(engineDir, '.env')),
	})
	return {
		env: Object.fromEntries(
			names.flatMap((name) => {
				const value = env[name]
				return value === undefined ? [] : [[name, value] as const]
			}),
		),
		ignoredInputs: [NodePath.join(engineDir, '.env')],
	}
}

/** What the App's or Core's build reads. Its tests count the same files toward its own crate. */
function programInputs(
	paths: WorktreePaths,
	packageName: 'copal' | 'amberite-app',
): ReadonlyArray<string> {
	const inputs = workspaceInputs(paths, packageName)
	// The App's version comes from the frontend.
	return packageName === 'amberite-app' ? [...inputs, 'apps/app-ui/package.json'] : inputs
}

/**
 * What a program in the root Cargo workspace (the App and Core) may read: the workspace settings
 * and the folders of `packageName` and every local crate it builds with. Crates it does not use,
 * such as labrinth, change without rebuilding it. When unsure whether a build reads something,
 * list it: a stale program is the worst outcome. Its tests also build its development-only crates.
 */
function workspaceInputs(
	paths: WorktreePaths,
	packageName: string,
	options?: { readonly tests: boolean },
): ReadonlyArray<string> {
	const settings = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', '.cargo']
	const crates = localCrates(paths.worktree)
	const root = [...crates.values()].find((crate) => crate.name === packageName)
	// The manifests do not read. Cargo prints why when it builds; until then, assume anything.
	if (!root) return [...settings, 'apps', 'packages']
	const folders = new Set<string>()
	const visit = (folder: string) => {
		if (folders.has(folder)) return
		folders.add(folder)
		for (const dependency of crates.get(folder)?.dependencies ?? []) visit(dependency)
	}
	visit(root.folder)
	if (options?.tests) for (const dependency of root.devDependencies) visit(dependency)
	const checkout = NodeFS.realpathSync.native(paths.worktree)
	const nested = submodules(paths.worktree)
	// A crate inside a submodule (rsfx) counts its whole submodule, which `inputContents` hashes.
	const own = [...folders].map((folder) => {
		const file = NodePath.relative(checkout, folder).replaceAll('\\', '/')
		return nested.find((submodule) => file.startsWith(`${submodule}/`)) ?? file
	})
	return [...settings, ...new Set(own), ...importedPackages(paths.worktree, own)]
}

/** The checkout's submodules, by path from it. */
export function submodules(worktree: string): ReadonlyArray<string> {
	const listed = NodeChildProcess.spawnSync(
		'git',
		['config', '--file', '.gitmodules', '--get-regexp', String.raw`\.path$`],
		{ cwd: worktree, encoding: 'utf8', windowsHide: true },
	)
	if (listed.status !== 0) return []
	return listed.stdout.split(/\r?\n/).flatMap((line) => line.split(' ')[1] ?? [])
}

/**
 * The folders of the JavaScript workspace packages that `rsfx::import!` names in the Rust under
 * `folders`, found by name the way rsfx finds them. Rust compiles their TypeScript in.
 */
export function importedPackages(
	worktree: string,
	folders: ReadonlyArray<string>,
): ReadonlyArray<string> {
	const found = NodeChildProcess.spawnSync(
		'git',
		[
			'grep',
			'--untracked',
			'-h',
			'-o',
			'-E',
			'from "[^".][^"]*"',
			'--',
			...folders.map((folder) => `${folder}/*.rs`),
		],
		{ cwd: worktree, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
	)
	const names = new Set(
		found.stdout.split(/\r?\n/).flatMap((line) => {
			const specifier = /^from "(.+)"$/.exec(line)?.[1]
			if (!specifier) return []
			return [
				specifier
					.split('/')
					.slice(0, specifier.startsWith('@') ? 2 : 1)
					.join('/'),
			]
		}),
	)
	if (names.size === 0) return []
	return git(['ls-files', '-z', '--', 'package.json', '*/package.json'], worktree)
		.split('\0')
		.flatMap((manifest) => {
			if (!manifest) return []
			try {
				const { name } = JSON.parse(
					NodeFS.readFileSync(NodePath.join(worktree, manifest), 'utf8'),
				) as { name?: unknown }
				return typeof name === 'string' && names.has(name) ? [NodePath.posix.dirname(manifest)] : []
			} catch {
				return []
			}
		})
}

type LocalCrate = {
	/** Folders of the local crates it builds with. Development-only ones are left out. */
	readonly dependencies: ReadonlyArray<string>
	/** Folders of the local crates only its tests, examples and benchmarks build with. */
	readonly devDependencies: ReadonlyArray<string>
	/** The features it declares. */
	readonly features: ReadonlyArray<string>
	readonly folder: string
	readonly name: string
	/** Cargo target flags that select its tests: its library, programs and integration tests. */
	readonly testTargets: ReadonlyArray<string>
}
const localCratesResults = new Map<string, ReadonlyMap<string, LocalCrate>>()
/** The workspace's crates by folder, as Cargo reports them. Empty when the manifests do not read. */
function localCrates(worktree: string): ReadonlyMap<string, LocalCrate> {
	const known = localCratesResults.get(worktree)
	if (known) return known
	const metadata = NodeChildProcess.spawnSync(
		'cargo',
		['metadata', '--no-deps', '--offline', '--format-version', '1'],
		{ cwd: worktree, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
	)
	const crates = new Map<string, LocalCrate>()
	if (metadata.status === 0) {
		const { packages } = JSON.parse(metadata.stdout) as {
			packages: ReadonlyArray<{
				dependencies: ReadonlyArray<{ kind: string | null; path?: string }>
				features: Readonly<Record<string, unknown>>
				manifest_path: string
				name: string
				targets: ReadonlyArray<{ kind: ReadonlyArray<string>; name: string }>
			}>
		}
		for (const crate of packages) {
			const folder = NodePath.dirname(crate.manifest_path)
			const local = (dev: boolean) =>
				crate.dependencies.flatMap((dependency) =>
					dependency.path && (dependency.kind === 'dev') === dev ? [dependency.path] : [],
				)
			crates.set(folder, {
				dependencies: local(false),
				devDependencies: local(true),
				features: Object.keys(crate.features),
				folder,
				name: crate.name,
				testTargets: crate.targets.flatMap((target) =>
					target.kind.includes('lib')
						? ['--lib']
						: target.kind.includes('bin')
							? ['--bin', target.name]
							: target.kind.includes('test')
								? ['--test', target.name]
								: [],
				),
			})
		}
	}
	localCratesResults.set(worktree, crates)
	return crates
}

/**
 * Each checkout compiles into its own `target/dev`, so builds never wait on each other or replace
 * each other's output; `seedBuildOutput` starts it from another checkout's.
 * Finished programs go to one folder every checkout shares.
 */
function workspaceBuildDirs(paths: WorktreePaths): Pick<ProgramBuild, 'cacheDir' | 'targetDir'> {
	return {
		cacheDir: NodePath.join(paths.primary, 'target', 'dev-bin'),
		targetDir: NodePath.join(paths.worktree, 'target', 'dev'),
	}
}

function programFile(name: string): string {
	return process.platform === 'win32' ? `${name}.exe` : name
}

/**
 * Names a program by everything that goes into building it, wherever the checkout is. Two
 * checkouts with the same key can run the same program.
 */
export function programKey(
	worktree: string,
	build: Pick<ProgramBuild, 'cargoArgs' | 'env' | 'ignoredInputs' | 'inputs'>,
): string {
	const hash = NodeCrypto.createHash('sha256')
	const add = (...parts: ReadonlyArray<string>) => {
		for (const part of parts) hash.update(part).update('\0')
	}
	add(process.platform, process.arch, ...build.cargoArgs)
	add(JSON.stringify(Object.entries(build.env).sort(([left], [right]) => (left < right ? -1 : 1))))
	const contents = inputContents(worktree, build)
	for (const file of [...contents.keys()].sort()) add(file, contents.get(file)!)
	return hash.digest('hex').slice(0, 20)
}

/**
 * Every file the build reads, relative to the checkout with `/`, and its content as Git would
 * store it, so the same content gives the same hash whether it is committed, staged, edited, or new.
 */
function inputContents(
	worktree: string,
	build: Pick<ProgramBuild, 'ignoredInputs' | 'inputs'>,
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
		build.inputs.some((input) => submodule === input || submodule.startsWith(`${input}/`)),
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
			const files = inputContents(folder, { ignoredInputs: [], inputs: ['.'] })
			for (const [file, hash] of files) contents.set(`${submodule}/${file}`, hash)
		}
	}
	if (present.length > 0) {
		const hashes = git(['hash-object', '--stdin-paths'], worktree, present.join('\n')).split('\n')
		present.forEach((file, index) => contents.set(file, hashes[index]!.trim()))
	}
	for (const file of build.ignoredInputs) {
		contents.set(
			NodePath.relative(worktree, file).replaceAll('\\', '/'),
			NodeFS.existsSync(file)
				? NodeCrypto.createHash('sha256').update(NodeFS.readFileSync(file)).digest('hex')
				: 'missing',
		)
	}
	return contents
}

/** Builds in progress in this runner by key, so the App and Core wait on one Cargo run. */
const programBuilds = new Map<string, Promise<string | undefined>>()

/**
 * The folder holding this build's programs for its current inputs, built first when there is
 * none. `undefined` when the build failed or the runner is stopping.
 */
function ensureProgram(
	worktree: string,
	spec: Pick<ProcessSpec, 'env' | 'label'>,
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

async function buildProgram(
	worktree: string,
	spec: Pick<ProcessSpec, 'env' | 'label'>,
	build: ProgramBuild,
	builds: Set<NodeChildProcess.ChildProcess>,
	stopped: () => boolean,
	initialKey: string,
): Promise<string | undefined> {
	const cache = build.cacheDir
	const cached = (key: string) => NodePath.join(cache, key)
	const complete = (key: string) =>
		build.programs.every((program) => NodeFS.existsSync(NodePath.join(cached(key), program)))
	let key = initialKey
	// The shared program folder is <primary>/target/dev-bin.
	const primary = NodePath.resolve(cache, '..', '..')
	const asked = performance.now()
	if (complete(key)) {
		runnerLog('info', `${spec.label} using ${cached(key)}`)
	} else if (await downloadPrograms(worktree, build, key, builds, stopped)) {
		runnerLog('info', `${spec.label} downloaded ${cached(key)}, built by CI`)
		const download = Math.round(performance.now() - asked)
		recordTiming(primary, {
			kind: 'build',
			worktree,
			program: build.programs.join(' '),
			key,
			result: 'ok',
			ms: { download, total: download },
		})
	} else {
		const started = performance.now()
		// Looking for a download that was not there, before compiling.
		const lookup = started - asked
		const timings: CargoTimings[] = []
		let result: 'ok' | 'failed' = 'failed'
		try {
			while (!complete(key)) {
				if (stopped()) return undefined
				runnerLog('info', `${spec.label} building ${build.programs.join(', ')} (${key})`)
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
	for (const { entry } of keys.slice(CACHED_PROGRAMS).filter(({ entry }) => entry !== key)) {
		try {
			NodeFS.rmSync(NodePath.join(cache, entry), { recursive: true })
		} catch {
			// Still running in another checkout.
		}
	}
	return cached(key)
}

/** The artifact CI keeps a build's programs in, and a checkout with the same key looks for. */
function programsArtifact(key: string): string {
	return `programs-${process.platform}-${process.arch}-${key}`
}

const PROGRAMS_WORKFLOW = '.github/workflows/dev-programs.yml'
const PROGRAMS_BRANCH = 'main'

/**
 * Fetches the programs CI built for this key into the cache, so a checkout whose Rust is on the
 * default branch compiles nothing. False when there are none, or `gh` is missing, signed out or
 * offline. It runs what it downloads, so only a run of the programs workflow that someone with write
 * access started counts, in this repository, for a commit on the default branch.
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
	const complete = () =>
		build.programs.every((program) =>
			NodeFS.existsSync(NodePath.join(build.cacheDir, key, program)),
		)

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
		const listed = await api(`artifacts?name=${programsArtifact(key)}&per_page=100`)
		if (listed === undefined) return false
		const { artifacts } = JSON.parse(listed) as {
			artifacts: ReadonlyArray<{
				readonly expired: boolean
				readonly id: number
				readonly workflow_run?: {
					readonly head_branch: string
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
				listing?.head_branch !== PROGRAMS_BRANCH ||
				typeof listing.repository_id !== 'number' ||
				listing.head_repository_id !== listing.repository_id
			) {
				continue
			}
			// The listing names a branch, which a tag or a pull request's head can share.
			const details = await api(`runs/${listing.id}`)
			if (details === undefined) continue
			const { event, head_sha, path } = JSON.parse(details) as {
				readonly event: string
				readonly head_sha: string
				readonly path: string
			}
			const onBranch = await run(
				'git',
				['merge-base', '--is-ancestor', head_sha, `origin/${PROGRAMS_BRANCH}`],
				30_000,
			)
			const started = event === 'push' || event === 'workflow_dispatch'
			if (started && path === PROGRAMS_WORKFLOW && onBranch !== undefined) {
				trusted = id
				break
			}
		}
		if (trusted === undefined) return false
		NodeFS.mkdirSync(partial, { recursive: true })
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
		return complete()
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
function compiledDetails(worktree: string, timings: ReadonlyArray<CargoTimings>) {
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

/** Written whole, then renamed into place, so a stopped runner never leaves half a record. */
function writeRecord(file: string, record: unknown): void {
	NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
	const partial = `${file}.${process.pid}.partial`
	NodeFS.writeFileSync(partial, JSON.stringify(record, null, '\t'))
	NodeFS.renameSync(partial, file)
}

/** Whether Cargo succeeded. */
async function runCargo(
	spec: Pick<ProcessSpec, 'env' | 'label'>,
	build: Pick<ProgramBuild, 'cwd' | 'env' | 'targetDir'>,
	builds: Set<NodeChildProcess.ChildProcess>,
	args: ReadonlyArray<string>,
): Promise<boolean> {
	if (!NodeFS.existsSync(NodePath.join(build.targetDir, 'debug'))) {
		await seedBuildOutput(build.cwd, build.targetDir, spec.label)
	}
	NodeFS.mkdirSync(build.targetDir, { recursive: true })
	cargoRunning(build.targetDir)
	// The marker first: a copy that read the old `CARGO_STARTED` then sees the new one.
	const running = NodePath.join(
		build.targetDir,
		`${CARGO_RUNNING}.${process.pid}.${NodeCrypto.randomUUID()}`,
	)
	NodeFS.writeFileSync(running, '')
	try {
		NodeFS.writeFileSync(NodePath.join(build.targetDir, CARGO_STARTED), NodeCrypto.randomUUID())
		const child = NodeChildProcess.spawn('cargo', args, {
			cwd: build.cwd,
			detached: process.platform !== 'win32',
			env: cargoEnv({ ...spec.env, ...build.env, CARGO_TARGET_DIR: build.targetDir }),
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		})
		builds.add(child)
		try {
			// Cargo can outlive this process when it is killed, and keeps writing.
			NodeFS.writeFileSync(running, String(child.pid ?? ''))
		} catch {
			// The marker still names this process, which waits for Cargo below.
		}
		// Compiles started by any checkout run behind whatever the person is doing. Windows gives
		// the compiler processes Cargo starts the same priority.
		try {
			if (child.pid) NodeOS.setPriority(child.pid, NodeOS.constants.priority.PRIORITY_BELOW_NORMAL)
		} catch {
			// Already finished.
		}
		pipeOutput(child.stdout, spec.label, process.stdout)
		pipeOutput(child.stderr, spec.label, process.stderr)
		const code = await new Promise<number>((resolve) => {
			child.once('error', (error) => {
				runnerLog('error', `Could not start cargo: ${error.message}`)
				resolve(1)
			})
			child.once('close', (exitCode) => resolve(exitCode ?? 1))
		})
		builds.delete(child)
		return code === 0
	} finally {
		try {
			NodeFS.rmSync(running, { force: true })
		} catch {
			// Held open for a moment, as Windows does: `cargoRunning` removes it later.
		}
	}
}

/**
 * Starts a new build output from another checkout's, so only what differs from it compiles. Of
 * the checkouts that ran Cargo most recently, it takes the one that leaves the fewest crates to
 * compile. On a ReFS Dev Drive each copy is a block clone that takes no disk space until one side
 * changes. With no source to copy, Cargo compiles everything.
 */
export async function seedBuildOutput(
	worktree: string,
	targetDir: string,
	label: string,
): Promise<void> {
	const checkout = NodeFS.realpathSync.native(worktree)
	// Through the same links as `checkout`, which Cargo may report unresolved.
	const relative = (folder: string) =>
		NodePath.relative(checkout, NodeFS.realpathSync.native(folder)).replaceAll('\\', '/')
	const crates = [...localCrates(worktree).values()].map((crate) => ({
		folder: relative(crate.folder),
		name: crate.name,
		uses: [...crate.dependencies, ...crate.devDependencies].map(relative),
	}))
	// Unknown when the manifests do not read, so nothing could say what is unchanged.
	if (crates.length === 0) return
	const debug = NodePath.join(targetDir, 'debug')
	const unlock = await lockSeeding(targetDir, debug, label)
	if (!unlock) return
	try {
		const rust = [
			'Cargo.toml',
			'Cargo.lock',
			'rust-toolchain.toml',
			'clippy.toml',
			'.cargo',
			...crates.map((crate) => crate.folder),
		]
		const started = Date.now()
		const ours = checkoutState(worktree, rust)
		// How many crates a source leaves to compile: those with files that differ or that it wrote
		// after its last Cargo run, and every crate using them. A difference outside every crate,
		// such as in the lockfile, may make all of them compile. Then fewer differing files win.
		const ranking = (from: string, at: number, theirs: ReadonlyMap<string, string | undefined>) => {
			const changed = new Set<string>()
			let differing = 0
			let everything = false
			for (const [path, content] of ours) {
				try {
					const same = content !== undefined && theirs.get(path) === content
					const there = same && NodeFS.statSync(NodePath.join(from, path))
					// A folder's time changes with any file made in it, tracked or not.
					if (there && (!there.isFile() || there.mtimeMs <= at)) continue
				} catch {
					// Removed there meanwhile.
				}
				differing++
				// It changes what clippy reports, never what compiles.
				if (path === 'clippy.toml') continue
				const crate = crates
					.filter((crate) => path === crate.folder || path.startsWith(`${crate.folder}/`))
					.sort((left, right) => right.folder.length - left.folder.length)[0]
				if (crate) changed.add(crate.folder)
				else everything = true
			}
			for (const folder of changed) {
				for (const crate of crates) if (crate.uses.includes(folder)) changed.add(crate.folder)
			}
			return { compiles: everything ? crates.length : changed.size, differing }
		}
		const sources = git(['worktree', 'list', '--porcelain'], worktree)
			.split(/\r?\n/)
			.filter((line) => line.startsWith('worktree '))
			.map((line) => NodePath.join(line.slice('worktree '.length), 'target', 'dev'))
			.filter((source) => !samePath(source, targetDir))
			.filter((source) => idleRun(source) && NodeFS.existsSync(NodePath.join(source, 'debug')))
			.flatMap((source) => {
				try {
					return [{ source, at: NodeFS.statSync(NodePath.join(source, CARGO_STARTED)).mtimeMs }]
				} catch {
					return []
				}
			})
			.sort((left, right) => right.at - left.at)
			.slice(0, SEED_CANDIDATES)
			.flatMap((candidate) => {
				const from = NodePath.resolve(candidate.source, '..', '..')
				try {
					const theirs = checkoutState(from, rust)
					return [{ ...candidate, ...ranking(from, candidate.at, theirs), from, theirs }]
				} catch {
					// Removed meanwhile.
					return []
				}
			})
			.sort(
				(left, right) =>
					left.compiles - right.compiles || left.differing - right.differing || right.at - left.at,
			)
		for (const { from, source, theirs } of sources) {
			// Placed by a runner that took over a killed one's lock.
			if (NodeFS.existsSync(debug)) return
			const seeding = NodePath.join(targetDir, `seeding.${process.pid}.${NodeCrypto.randomUUID()}`)
			const before = idleRun(source)
			if (!before || !NodeFS.existsSync(NodePath.join(source, 'debug', '.fingerprint'))) continue
			const copied = performance.now()
			try {
				await copyBuildOutput(NodePath.join(source, 'debug'), seeding)
				if (idleRun(source) !== before) {
					runnerLog('info', `${label} dropped a copy of ${source}, which ran Cargo meanwhile`)
					continue
				}
				const read = movePaths(
					seeding,
					from,
					worktree,
					debug,
					new Set(crates.map(({ name }) => name)),
				)
				// Files crates read outside every crate, such as the App's models, need times too.
				const outside = [...read].filter((path) => !ours.has(path) || !theirs.has(path))
				if (outside.length > 0) {
					const [here, there] = [worktree, from].map((checkout) => checkoutState(checkout, outside))
					for (const path of outside) {
						ours.set(path, here!.get(path))
						theirs.set(path, there!.get(path))
					}
				}
				// Before the output is in place, so no Cargo run here sees it with the times unset.
				if (NodeFS.existsSync(debug)) return
				const kept = setSourceTimes(worktree, from, ours, theirs, started)
				NodeFS.renameSync(seeding, debug)
				runnerLog(
					'info',
					`${label} started its build output from ${source} in ${Math.round((performance.now() - copied) / 1000)}s, ${kept} of ${ours.size} Rust files unchanged`,
				)
				return
			} catch (error) {
				runnerLog('warning', `${label} could not copy ${source}: ${String(error)}`)
			} finally {
				try {
					NodeFS.rmSync(seeding, { force: true, recursive: true })
				} catch {
					// Held open for a moment, as Windows does: `cargoRunning` removes it later.
				}
			}
		}
	} catch (error) {
		runnerLog('warning', `${label} could not start its build output from another: ${String(error)}`)
	} finally {
		// Started empty when nothing was copied, so a runner waiting here compiles into it too,
		// rather than copying under this one's Cargo run.
		NodeFS.mkdirSync(debug, { recursive: true })
		unlock()
	}
}

/**
 * Lets one runner at a time start this build output. The others wait for it, then find it
 * started. `undefined` when another runner started it.
 */
async function lockSeeding(
	targetDir: string,
	debug: string,
	label: string,
): Promise<(() => void) | undefined> {
	NodeFS.mkdirSync(targetDir, { recursive: true })
	const lock = NodePath.join(targetDir, SEED_LOCK)
	const holder = () => {
		try {
			return NodeFS.readFileSync(lock, 'utf8')
		} catch {
			return undefined
		}
	}
	const age = () => {
		try {
			return Date.now() - NodeFS.statSync(lock).mtimeMs
		} catch {
			return 0
		}
	}
	const mine = String(process.pid)
	let told = false
	for (;;) {
		if (NodeFS.existsSync(debug)) return undefined
		try {
			NodeFS.writeFileSync(lock, mine, { flag: 'wx' })
			return () => {
				try {
					if (holder() === mine) NodeFS.rmSync(lock, { force: true })
				} catch {
					// Held open for a moment, as Windows does. The output exists, so no one waits on it.
				}
			}
		} catch (error) {
			if (!isRecord(error) || error.code !== 'EEXIST') throw error
		}
		const seen = holder()
		// A runner killed while seeding leaves its lock, empty if killed as it wrote it. Read again
		// before removing it: another waiter may already have taken it over.
		const dead = seen ? !processIsRunning(Number(seen)) : seen === '' && age() > 5000
		if (dead) {
			try {
				if (holder() === seen) NodeFS.rmSync(lock, { force: true })
			} catch {
				// Held open for a moment, as Windows does.
			}
			continue
		}
		if (seen && !told) {
			runnerLog('info', `${label} waits for runner ${seen}, which is starting ${debug}`)
			told = true
		}
		await new Promise((resolve) => setTimeout(resolve, 500))
	}
}

/** The latest Cargo run in a build output, while none runs there. */
function idleRun(targetDir: string): string | undefined {
	try {
		// Read before the markers, the reverse of the order `runCargo` writes them.
		const run = NodeFS.readFileSync(NodePath.join(targetDir, CARGO_STARTED), 'utf8')
		return cargoRunning(targetDir) ? undefined : run
	} catch {
		return undefined
	}
}

/**
 * Whether a Cargo run is in progress in a build output, by its runner's or Cargo's process. Removes
 * what killed runners left: their markers, which a reused process ID would keep alive, and copies.
 */
function cargoRunning(targetDir: string): boolean {
	let running = false
	for (const entry of NodeFS.readdirSync(targetDir)) {
		const [name, pid] = entry.split('.')
		if (name !== CARGO_RUNNING && name !== 'seeding') continue
		const file = NodePath.join(targetDir, entry)
		const pids = [Number(pid)]
		try {
			if (name === CARGO_RUNNING) pids.push(Number(NodeFS.readFileSync(file, 'utf8')))
		} catch {
			// Removed this instant.
		}
		if (pids.some((alive) => alive > 0 && processIsRunning(alive))) {
			running ||= name === CARGO_RUNNING
			continue
		}
		try {
			NodeFS.rmSync(file, { force: true, recursive: true })
		} catch {
			// Held open for a moment, as Windows does: a later run removes it.
		}
	}
	return running
}

/**
 * Copies `from` (a build output's `debug`), several files at a time, leaving out files Cargo is
 * writing or removing.
 */
async function copyBuildOutput(from: string, to: string): Promise<void> {
	const files: Array<readonly [string, string]> = []
	const walk = (source: string, target: string) => {
		NodeFS.mkdirSync(target, { recursive: true })
		for (const entry of NodeFS.readdirSync(source, { withFileTypes: true })) {
			// The compiler's own scratch files and folders.
			if (entry.name.startsWith('.tmp') || entry.name.startsWith('rmeta')) continue
			const pair = [NodePath.join(source, entry.name), NodePath.join(target, entry.name)] as const
			if (entry.isDirectory()) walk(...pair)
			else if (entry.isFile()) files.push(pair)
		}
	}
	for (const folder of SEEDED_FOLDERS) {
		if (!NodeFS.existsSync(NodePath.join(from, folder))) continue
		walk(NodePath.join(from, folder), NodePath.join(to, folder))
	}
	let next = 0
	let failed = false
	const copy = async () => {
		while (!failed && next < files.length) {
			const [source, target] = files[next++]!
			try {
				// Windows keeps the file's times, which Cargo compares; elsewhere they are copied over.
				await NodeFS.promises.copyFile(source, target, NodeFS.constants.COPYFILE_FICLONE)
				if (process.platform !== 'win32') {
					const { atime, mtime } = await NodeFS.promises.stat(source)
					await NodeFS.promises.utimes(target, atime, mtime)
				}
			} catch (error) {
				if (isRecord(error) && error.code === 'ENOENT') continue
				failed = true
				throw error
			}
		}
	}
	// Every copy stops before the caller removes the folder.
	const copies = await Promise.allSettled(Array.from({ length: SEED_COPIES }, copy))
	const rejected = copies.find((copy) => copy.status === 'rejected')
	if (rejected) throw rejected.reason
}

/**
 * Points what Cargo and build scripts recorded about other checkouts at this one: the App's icons,
 * the folders tauri's permission files are in, and files crates read outside their folder. Older
 * copies may name a checkout since deleted. The times stay, since Cargo compares them. Returns the
 * files crates read here, relative to it.
 */
function movePaths(
	seeding: string,
	from: string,
	to: string,
	debug: string,
	/** The local crates' names. */
	crates: ReadonlySet<string>,
): ReadonlySet<string> {
	const json = (path: string) => JSON.stringify(path).slice(1, -1)
	const exact = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	// Windows paths ignore case, so a shell may have written another drive letter's case.
	const flags = process.platform === 'win32' ? 'gi' : 'g'
	const checkout = new RegExp(`${exact(from)}(?=[\\\\/])`, flags)
	const checkoutInJson = new RegExp(`${exact(json(from))}(?=\\\\\\\\|/)`, flags)
	const outputs =
		process.platform === 'win32'
			? /[A-Za-z]:\\(?:[^\\/\r\n"';:]+\\)*?target\\dev\\debug\\/g
			: /\/(?:[^\\/\s"';:]+\/)*?target\/dev\/debug\//g
	// JSON doubles each `\`.
	const outputsInJson = new RegExp(outputs.source.replaceAll('\\\\', '\\\\\\\\'), 'g')
	const move = (text: string) =>
		text
			.replace(checkout, () => to)
			.replace(checkoutInJson, () => json(to))
			.replace(outputs, () => `${debug}${NodePath.sep}`)
			.replace(outputsInJson, () => json(`${debug}${NodePath.sep}`))
	const visit = (file: string) => {
		const { atime, mtime, size } = NodeFS.statSync(file)
		if (size > 1024 * 1024) return
		const text = NodeFS.readFileSync(file, 'utf8')
		if (text.includes('\0')) return
		const moved = move(text)
		if (moved === text) return
		NodeFS.writeFileSync(file, moved)
		NodeFS.utimesSync(file, atime, mtime)
	}
	const walk = (folder: string) => {
		for (const entry of NodeFS.readdirSync(folder, { withFileTypes: true })) {
			const path = NodePath.join(folder, entry.name)
			if (entry.isDirectory()) walk(path)
			else if (entry.isFile()) visit(path)
		}
	}
	const build = NodePath.join(seeding, 'build')
	for (const unit of NodeFS.existsSync(build) ? NodeFS.readdirSync(build) : []) {
		for (const name of ['output', 'root-output']) {
			const file = NodePath.join(build, unit, name)
			if (NodeFS.existsSync(file)) visit(file)
		}
		const out = NodePath.join(build, unit, 'out')
		if (NodeFS.existsSync(out)) walk(out)
	}
	const read = new Set<string>()
	const fingerprints = NodePath.join(seeding, '.fingerprint')
	for (const unit of NodeFS.existsSync(fingerprints) ? NodeFS.readdirSync(fingerprints) : []) {
		if (!crates.has(unit.replace(/-[0-9a-f]{16}$/, ''))) continue
		for (const name of NodeFS.readdirSync(NodePath.join(fingerprints, unit))) {
			if (name.startsWith('dep-')) moveDepInfo(NodePath.join(fingerprints, unit, name), to, read)
		}
	}
	return read
}

/**
 * Points the files Cargo recorded a local crate reading outside its folder, such as the
 * workspace's `Cargo.toml`, at this checkout. Each is the longest ending of its path that is a file
 * here. Cargo finds them missing once their checkout is deleted, and compiles the crate again.
 */
function moveDepInfo(file: string, to: string, read: Set<string>): void {
	const bytes = NodeFS.readFileSync(file)
	// Cargo's format: a version, the files (a kind, a path and maybe a checksum), then environment
	// variables. Any other version is left alone, and compiles again at worst.
	if (!bytes.subarray(0, 6).equals(Buffer.from([1, 0, 0, 0, 0xff, 1]))) return
	const here = new Set(NodeFS.readdirSync(to))
	const move = (path: string) => {
		if (!NodePath.isAbsolute(path)) return path
		for (const { index } of path.matchAll(/[\\/]/g)) {
			const rest = path.slice(index + 1)
			const top = rest.split(/[\\/]/)[0]
			if (top && here.has(top) && NodeFS.existsSync(NodePath.join(to, rest))) {
				read.add(NodePath.relative(to, NodePath.join(to, rest)).replaceAll('\\', '/'))
				return `${to}${path[index]}${rest}`
			}
		}
		return path
	}
	const parts: Array<Buffer> = []
	let at = 6
	let copied = 0
	const take = (length: number) => {
		if (at + length > bytes.length) throw new RangeError('Shorter than its lengths say.')
		at += length
		return bytes.subarray(at - length, at)
	}
	const size = () => take(4).readUInt32LE(0)
	try {
		for (let files = size(); files > 0; files--) {
			take(1)
			const start = at
			const path = take(size()).toString('utf8')
			const moved = move(path)
			if (moved !== path) {
				const text = Buffer.from(moved, 'utf8')
				const length = Buffer.alloc(4)
				length.writeUInt32LE(text.length)
				parts.push(bytes.subarray(copied, start), length, text)
				copied = at
			}
			if (take(1)[0]) {
				take(8)
				take(size())
			}
		}
		for (let variables = size(); variables > 0; variables--) {
			take(size())
			if (take(1)[0]) take(size())
		}
	} catch {
		return
	}
	if (at !== bytes.length || parts.length === 0) return
	parts.push(bytes.subarray(copied))
	const { atime, mtime } = NodeFS.statSync(file)
	NodeFS.writeFileSync(file, Buffer.concat(parts))
	NodeFS.utimesSync(file, atime, mtime)
}

/**
 * Cargo compiles a crate when a file it read is newer than its build, and the copied output keeps
 * its times in `from`. So each Rust file and folder the same in `from` gets its time there, and
 * every other one, or one written since `started`, the time now. Returns how many kept theirs.
 */
function setSourceTimes(
	worktree: string,
	from: string,
	ours: ReadonlyMap<string, string | undefined>,
	theirs: ReadonlyMap<string, string | undefined>,
	started: number,
): number {
	const now = new Date()
	let kept = 0
	for (const [path, content] of ours) {
		const file = NodePath.join(worktree, path)
		try {
			const edited = NodeFS.statSync(file).mtimeMs > started
			if (!edited && content !== undefined && theirs.get(path) === content) {
				const { atime, mtime } = NodeFS.statSync(NodePath.join(from, path))
				NodeFS.utimesSync(file, atime, mtime)
				kept++
			} else {
				NodeFS.utimesSync(file, now, now)
			}
		} catch {
			// Removed meanwhile, here or in `from`. Cargo finds it missing or new.
			try {
				NodeFS.utimesSync(file, now, now)
			} catch {
				// Removed here.
			}
		}
	}
	return kept
}

/**
 * The files and folders under `paths` in a checkout, each by what Cargo would see change: a file's
 * blob, a folder's entries. Files edited, new or removed are there with no content, so they never
 * count as unchanged. The engine's `.env`, which build scripts read but Git ignores, is there by
 * its content.
 */
function checkoutState(
	checkout: string,
	paths: ReadonlyArray<string>,
): Map<string, string | undefined> {
	const state = new Map<string, string | undefined>()
	const folders = new Map<string, Set<string>>()
	const list = (path: string) => {
		for (let child = path; child.includes('/'); child = NodePath.posix.dirname(child)) {
			const folder = NodePath.posix.dirname(child)
			folders.set(folder, (folders.get(folder) ?? new Set()).add(NodePath.posix.basename(child)))
		}
	}
	const edited = new Set(
		git(['ls-files', '-m', '-o', '-d', '--exclude-standard', '-z', '--', ...paths], checkout)
			.split('\0')
			.filter(Boolean),
	)
	for (const entry of git(['ls-files', '-s', '-z', '--', ...paths], checkout).split('\0')) {
		const fields = /^(?<mode>\d+) (?<blob>\w+) \d+\t(?<path>.+)$/s.exec(entry)?.groups
		// Symlinks and submodules have no time of their own.
		if (!fields?.blob || !fields.path || fields.mode === '120000' || fields.mode === '160000') {
			continue
		}
		if (!edited.has(fields.path)) {
			list(fields.path)
			state.set(fields.path, fields.blob)
		}
	}
	for (const path of edited) {
		if (!NodeFS.existsSync(NodePath.join(checkout, path))) continue
		list(path)
		state.set(path, undefined)
	}
	for (const [folder, names] of folders) state.set(folder, [...names].sort().join('\0'))
	const env = 'packages/engine/.env'
	try {
		state.set(env, NodeFS.readFileSync(NodePath.join(checkout, env), 'utf8'))
	} catch {
		// None here: the build scripts see it missing.
	}
	return state
}

/**
 * What Cargo runs with. `RUSTC_BOOTSTRAP` changes every crate's fingerprint, so one shell that sets
 * it would compile everything again, and the next shell without it again.
 */
function cargoEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const { RUSTC_BOOTSTRAP: _, ...rest } = env
	return rest
}

/** Numbered by place in the stack, so the same folder serves whatever a fixture names its App. */
function appDataPath(paths: WorktreePaths, index: number): string {
	return NodePath.join(paths.appsData, String(index))
}

function coreDataPath(paths: WorktreePaths, index: number): string {
	return NodePath.join(paths.coresData, String(index))
}

function spawnProcess(
	worktree: string,
	spec: ProcessSpec,
	program: string | undefined,
): RunningProcess {
	const child = NodeChildProcess.spawn(
		program ?? process.execPath,
		program ? [...spec.args] : [resolveVpPath(worktree), ...spec.args],
		{
			cwd: spec.cwd,
			detached: process.platform !== 'win32',
			env: spec.env,
			stdio: ['pipe', 'pipe', 'pipe'],
			windowsHide: true,
		},
	)
	runnerLog('info', `${spec.label} PID ${child.pid ?? 'unavailable'}`)
	pipeOutput(child.stdout, spec.label, process.stdout)
	pipeOutput(child.stderr, spec.label, process.stderr)

	const done = new Promise<number>((resolve, reject) => {
		child.once('error', (error) =>
			reject(new DevRunnerError(`Could not start ${spec.label}: ${error.message}`)),
		)
		child.once('close', (code, signal) => {
			if (code !== null) resolve(code)
			else resolve(signal ? 1 : 0)
		})
	})

	return { child, done, label: spec.label }
}

/** Stops a process the runner started, and everything that process started. */
function stopChild(child: NodeChildProcess.ChildProcess): void {
	const pid = child.pid
	if (!pid || child.exitCode !== null) return

	if (process.platform === 'win32') {
		NodeChildProcess.spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
			stdio: 'ignore',
			windowsHide: true,
		})
		return
	}

	try {
		process.kill(-pid, 'SIGTERM')
	} catch {
		child.kill('SIGTERM')
	}
}

function pipeOutput(
	stream: NodeJS.ReadableStream | null,
	label: string,
	destination: NodeJS.WritableStream,
	onLine?: (line: string) => void,
	rewrite: (line: string) => string = (line) => line,
): void {
	if (!stream) return
	const lines = NodeReadline.createInterface({ input: stream })
	let previousLine = ''
	const seenRepeatedNoise = new Set<string>()
	lines.on('line', (raw) => {
		const line = rewrite(raw)
		const plainLine = stripAnsi(line).trimEnd()
		onLine?.(plainLine)
		const noise = REPEATED_NOISE.find((text) => plainLine.includes(text))
		if (
			!plainLine.trim() ||
			isNoisyProgressLine(plainLine) ||
			plainLine === previousLine ||
			(noise && seenRepeatedNoise.has(noise))
		)
			return
		if (noise) seenRepeatedNoise.add(noise)
		previousLine = plainLine
		const displayedLine =
			plainLine.length > 4_000 ? `${plainLine.slice(0, 4_000)} … truncated` : line.trimEnd()
		destination.write(`[${label}] ${displayedLine}\n`)
	})
}

function isNoisyProgressLine(line: string): boolean {
	return (
		/^\s*Finished\s+/.test(line) ||
		/^\s*(?:Building|Checking|Fetch)\s+\[[= >-]+\]/.test(line) ||
		// The timing log keeps what the report said, then removes it.
		/^\s*Timing report saved to /.test(line) ||
		/^Browserslist: browsers data \(caniuse-lite\) is .+ old\./.test(line) ||
		/^\s*npx update-browserslist-db@latest$/.test(line) ||
		/^\s*Why you should do it regularly: https:\/\/github\.com\/browserslist\/update-db#readme$/.test(
			line,
		) ||
		/^\s*➜\s+press h \+ enter to show help$/.test(line)
	)
}

/** Harmless warnings that repeat on every request or page load. Only the first of each is shown. */
const REPEATED_NOISE = [
	'Skipping origin header as it is a forbidden header',
	'if keeping the header is a desired behavior',
	"[TAURI] Couldn't find callback id",
	'This project is using Custom Message Compiler',
	'Game setting locales: options file read failed',
]

function stripAnsi(value: string): string {
	return NodeUtil.stripVTControlCharacters(value)
}

function runnerLog(level: LogLevel, message: string): void {
	const destination = level === 'error' ? process.stderr : process.stdout
	destination.write(`[dev-runner] ${message}\n`)
}

async function portIsAvailable(port: number, hosts: ReadonlyArray<string>): Promise<boolean> {
	for (const host of hosts) {
		if (!(await canListen(port, host))) return false
	}
	return true
}

function canListen(port: number, host: string): Promise<boolean> {
	return new Promise((resolve) => {
		const server = NodeNet.createServer()
		server.unref()
		server.once('error', () => resolve(false))
		server.listen({ host, port }, () => server.close(() => resolve(true)))
	})
}

function stableHash(value: string): number {
	return NodeCrypto.createHash('sha256').update(value).digest().readUInt32BE(0)
}

function samePath(left: string, right: string): boolean {
	const normalize = (value: string) => {
		const resolved = NodePath.resolve(value)
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved
	}
	return normalize(left) === normalize(right)
}

function currentBranch(worktree: string): string {
	return git(['branch', '--show-current'], worktree) || NodePath.basename(worktree)
}

function git(args: ReadonlyArray<string>, cwd: string, input?: string): string {
	const result = NodeChildProcess.spawnSync('git', args, {
		cwd,
		encoding: 'utf8',
		input,
		maxBuffer: 256 * 1024 * 1024,
		windowsHide: true,
	})
	if (result.status !== 0) {
		throw new DevRunnerError(result.stderr.trim() || `git ${args.join(' ')} failed.`)
	}
	return result.stdout.trim()
}

function readEnv(path: string): NodeJS.ProcessEnv {
	if (!NodeFS.existsSync(path)) return {}
	return NodeUtil.parseEnv(NodeFS.readFileSync(path, 'utf8'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function prepareLocalBackend(paths: WorktreePaths, env: NodeJS.ProcessEnv): void {
	const ticketKey = localTicketKey(NodePath.join(paths.data, 'backend'))
	const variables = `LOCAL_DEV=true\nLOCAL_DEV_SECRET=${env.LOCAL_DEV_SECRET}\nTICKET_KEY=${ticketKey}\n`
	NodeFS.writeFileSync(NodePath.join(paths.data, 'backend', '.dev.vars'), variables, {
		mode: 0o600,
	})
}

/** Brings the backend's database up to the current schema, creating it when it is missing. */
function migrateLocalBackend(paths: WorktreePaths, env: NodeJS.ProcessEnv): void {
	// Asking wrangler takes about 4 seconds even with nothing to apply. The stamp sits in the
	// storage folder, so it goes wherever that folder's data goes.
	const backend = NodePath.join(paths.worktree, 'apps', 'backend')
	const migrations = NodePath.join(backend, 'migrations')
	const stampPath = NodePath.join(paths.data, 'backend', 'v3', 'migrations.stamp')
	const stamp = NodeCrypto.createHash('sha256')
	for (const file of NodeFS.readdirSync(migrations).sort()) {
		stamp
			.update(file)
			.update('\0')
			.update(NodeFS.readFileSync(NodePath.join(migrations, file)))
	}
	const applied = stamp.digest('hex')
	if (NodeFS.existsSync(stampPath) && NodeFS.readFileSync(stampPath, 'utf8') === applied) return
	const result = NodeChildProcess.spawnSync(
		process.execPath,
		[
			resolveVpPath(paths.worktree),
			'exec',
			'wrangler',
			'd1',
			'migrations',
			'apply',
			'accounts',
			'--config',
			writeLocalWranglerConfig(backend),
			'--local',
			'--persist-to',
			NodePath.join(paths.data, 'backend'),
		],
		{
			cwd: backend,
			encoding: 'utf8',
			env,
			windowsHide: true,
		},
	)
	if (result.status !== 0) {
		throw new DevRunnerError(
			`Local account database migration failed.\n${result.stdout}${result.stderr}`,
		)
	}
	NodeFS.writeFileSync(stampPath, applied)
}

/**
 * The local backend's ticket key, made once in `ticket-key.json`, with its public half served as
 * `assets/core/keys.json` in place of the production keys in `apps/backend/public`. Returns the
 * private JWK for `TICKET_KEY`.
 */
function localTicketKey(backendData: string): string {
	const keyPath = NodePath.join(backendData, 'ticket-key.json')
	if (!NodeFS.existsSync(keyPath)) {
		const { privateKey } = NodeCrypto.generateKeyPairSync('ed25519')
		const jwk = { ...privateKey.export({ format: 'jwk' }), kid: `local-${NodeCrypto.randomUUID()}` }
		NodeFS.writeFileSync(keyPath, JSON.stringify(jwk), { mode: 0o600 })
	}
	const secret = NodeFS.readFileSync(keyPath, 'utf8').trim()
	const { kty, crv, kid, x } = JSON.parse(secret)
	const keysPath = NodePath.join(backendData, 'assets', 'core', 'keys.json')
	NodeFS.mkdirSync(NodePath.dirname(keysPath), { recursive: true })
	NodeFS.writeFileSync(keysPath, JSON.stringify({ keys: [{ kty, crv, kid, x }] }))
	return secret
}

function resolveVpPath(worktree: string): string {
	const path = NodePath.join(worktree, 'node_modules', 'vite-plus', 'bin', 'vp')
	if (!NodeFS.existsSync(path)) {
		throw new DevRunnerError('Vite+ is not installed. Run vp install first.')
	}
	return path
}

function writeRuntimeFile(paths: WorktreePaths, runtime: RuntimeFile): void {
	NodeFS.writeFileSync(paths.runtime, `${JSON.stringify(runtime, null, '\t')}\n`)
}

function stoppedRuntime(runtime: RuntimeFile): RuntimeFile {
	return {
		...runtime,
		pid: undefined,
		ready: false,
		programs: {},
		apps: runtime.apps.map(({ dataDir, index, name }) => ({ dataDir, index, name })),
	}
}

/** The runtime file, only while the dev runner that wrote it is still running. */
function readLiveRuntime(paths: WorktreePaths): RuntimeFile | undefined {
	if (!NodeFS.existsSync(paths.runtime)) return undefined
	let runtime: RuntimeFile
	try {
		runtime = JSON.parse(NodeFS.readFileSync(paths.runtime, 'utf8')) as RuntimeFile
	} catch {
		// The runner rewrites this file while it works; a torn read is simply "not yet".
		return undefined
	}
	return runtime.pid && processIsRunning(runtime.pid) ? runtime : undefined
}

/**
 * The live runtime file, once its PID is checked to be the runner that wrote it: a runner killed
 * outright leaves its PID behind, and Windows hands PIDs out again, to other runners too. The
 * check is slow, so ask it once.
 */
function readRunner(paths: WorktreePaths): RuntimeFile | undefined {
	const runtime = readLiveRuntime(paths)
	return runtime?.pid && runtime.started && processStarted(runtime.pid) === runtime.started
		? runtime
		: undefined
}

function processIsRunning(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		// Running, as another user or elevated.
		return isRecord(error) && error.code === 'EPERM'
	}
}

/** When the process with `pid` was created, as the OS reports it, or `undefined` when none runs. */
function processStarted(pid: number): string | undefined {
	const result =
		process.platform === 'win32'
			? NodeChildProcess.spawnSync(
					'powershell.exe',
					[
						'-NoProfile',
						'-Command',
						`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate.ToFileTimeUtc()`,
					],
					{ encoding: 'utf8', windowsHide: true },
				)
			: NodeChildProcess.spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' })
	return (result.status === 0 && result.stdout.trim()) || undefined
}

/** Whether a program answers: its port is open, or an App's local API is healthy. */
async function programAnswers(label: string, status: Status): Promise<boolean> {
	if (label === 'backend') return portIsOpen(status.ports.backend)
	if (label === 'app-frontend') return portIsOpen(status.ports.app)
	const core = status.cores.find((core) => `core:${core.index}` === label)
	if (core) return portIsOpen(Number(new URL(core.url).port))
	const app = status.apps.find((app) => `app:${app.index}` === label)
	return app ? appAnswers(app.tabUrl) : true
}

/** Whether an App answers on the local API base its tab URL carries. */
async function appAnswers(tabUrl: string): Promise<boolean> {
	const base = new URLSearchParams(new URL(tabUrl).hash.slice(1)).get('local')
	if (!base) return false
	try {
		const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) })
		return response.ok
	} catch {
		return false
	}
}

/**
 * Whether the frontend serves the App's page: the modules that start it (the entry, and the App
 * and routes it imports) and the dependencies they import. In a new checkout the frontend server
 * spends a minute or two preparing those, and holds the requests until it is done, so asking here
 * keeps that wait inside the command that waits for the stack.
 */
async function appPageLoads(frontendUrl: string): Promise<boolean> {
	/** The file's text, or `undefined` when the server answered with an error. */
	const load = async (path: string) => {
		const response = await fetch(new URL(path, frontendUrl), {
			signal: AbortSignal.timeout(60_000),
		})
		const text = await response.text()
		if (response.status === 500) throw pageError(path, text)
		return response.ok ? text : undefined
	}
	try {
		const modules = await Promise.all(['/src/main.ts', '/src/app.ts', '/src/routes.ts'].map(load))
		if (modules.some((text) => text === undefined)) return false
		const dependencies = new Set(
			modules.flatMap((text) =>
				[...text!.matchAll(/"(\/node_modules\/\.vite\/deps\/[^"]+)"/g)].map(([, path]) => path!),
			),
		)
		const loaded = await Promise.all([...dependencies].map(load))
		return loaded.every((text) => text !== undefined)
	} catch (error) {
		if (error instanceof PageError) throw error
		// Not answering yet, or still preparing after a minute. Asked again on the next check.
		return false
	}
}

/**
 * The App's page does not compile, so it will never load: whoever waits for the stack stops and
 * shows why. The frontend server answers such a request with an error page that carries the
 * compiler's error.
 */
function pageError(path: string, page: string): PageError {
	let detail = ''
	try {
		const error: unknown = JSON.parse(/const error = (\{.*\})/.exec(page)?.[1] ?? '')
		if (isRecord(error)) {
			detail = [error.message, error.frame].filter((part) => typeof part === 'string').join('\n')
		}
	} catch {
		// Not the frontend server's error page.
	}
	return new PageError({
		message: `The App's page does not compile (${path}).${detail ? `\n${detail}` : ''}`,
	})
}

function portIsOpen(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = NodeNet.connect({ host: 'localhost', port })
		const finish = (open: boolean) => {
			socket.destroy()
			resolve(open)
		}
		socket.setTimeout(2_000)
		socket.once('connect', () => finish(true))
		socket.once('error', () => finish(false))
		socket.once('timeout', () => finish(false))
	})
}

/** Prints what is running and where. Returns whether everything is ready to use. */
function printStatus(paths: WorktreePaths, status: Status): boolean {
	const ready = !status.starting && status.ready
	const state = status.pageError ? 'page does not compile' : ready ? 'ready' : 'starting'
	runnerLog('info', `dev PID ${status.pid} · ${state}`)
	if (status.pageError) runnerLog('error', status.pageError)
	/** Says so when a program is not simply running. */
	const note = (label: string) => {
		const program = status.programs[label]
		return program && program !== 'running' ? ` · ${program}` : ''
	}
	runnerLog('info', `backend ${status.urls.backend}${note('backend')}`)
	for (const core of status.cores) {
		runnerLog('info', `core:${core.index} ${core.url}${note(`core:${core.index}`)}`)
	}
	for (const app of status.apps) {
		runnerLog('info', `app:${app.index} (${app.name})${note(`app:${app.index}`)}`)
		runnerLog('info', `  tab: ${app.tabUrl}`)
	}
	runnerLog('info', `log ${devLogPath(paths.data)}`)
	return ready
}

/** `status --wait`: waits until the stack that is starting is ready, or says why it is not. */
const waitUntilReady = (data: string) =>
	withRunner(data, current).pipe(
		// A `dev` started a moment ago has not opened its socket yet.
		Effect.retry({ schedule: Schedule.spaced('500 millis'), times: 60 }),
		Effect.andThen(
			withRunner(
				data,
				untilReady().pipe(
					Effect.catchTags({
						StillStarting: ({ message }) =>
							Effect.sync(() =>
								runnerLog('warning', `${message} Run vp run status --wait again to keep waiting.`),
							).pipe(Effect.andThen(current)),
					}),
				),
			),
		),
	)

/**
 * The running stack, or one started for this command that stops once `release` disconnects from
 * it, or this process ends. A stack started here waits for the command's fixture.
 */
export async function holdStack(
	paths: WorktreePaths,
): Promise<{ readonly runner: ConnectedRunner; readonly release: () => Promise<void> }> {
	const running = await Effect.runPromise(Effect.option(withRunner(paths.data, current)))
	if (Option.isSome(running)) {
		const runner = await connectRunner(paths)
		await runner.untilStarted()
		return { runner, release: runner.close }
	}
	const child = NodeChildProcess.spawn(
		process.execPath,
		[NodeURL.fileURLToPath(import.meta.url), 'dev', '--held', '--hide-windows'],
		// Detached, so a holder killed outright does not take the runner down before it stops its
		// programs (on Windows a child dies with its parent); it stops once the connection closes.
		{ cwd: paths.worktree, detached: true, stdio: 'ignore', windowsHide: true },
	)
	let exited = false
	const closed = new Promise<void>((resolve) =>
		child.once('close', () => {
			exited = true
			resolve()
		}),
	)
	// Until its socket opens, which comes before it builds anything.
	await Effect.runPromise(
		withRunner(paths.data, current).pipe(
			Effect.retry({ schedule: Schedule.spaced('200 millis'), while: () => !exited }),
			Effect.mapError(
				() => new DevRunnerError(`The dev stack stopped. See ${devLogPath(paths.data)}`),
			),
		),
	)
	const runner = await connectRunner(paths)
	await runner.hold()
	await runner.untilStarted()
	runnerLog('info', `Started a stack for this run. It stops when the run ends.`)
	return {
		runner,
		release: async () => {
			await runner.close()
			await closed
		},
	}
}

/**
 * `fixture <name>`: replaces the running stack's data with what the fixture builds, waits until
 * it is ready, and prints where to reach it.
 */
async function applyFixture(paths: WorktreePaths, name: string): Promise<void> {
	const runner = await connectRunner(paths)
	try {
		// First, so the kit's own imports of the contracts resolve.
		;(await import(fixturesSource(paths, 'packages.ts'))).resolvePackages()
		const fixtures = await import(fixturesSource(paths, 'run.ts'))
		const file: string = fixtures.resolveFixture(paths.worktree, name)
		if (!(await fixtures.checkTypes(paths.worktree, file))) {
			process.exitCode = 1
			return
		}
		const first = process.env[FIRST_APPLY] === String(runner.runtime().pid)
		if (!first) await runner.untilStarted()
		const endTurn = await runner.turn()
		const waitStarted = performance.now()
		const record = (result: 'ok' | 'failed') =>
			recordTiming(paths.primary, {
				kind: 'fixture',
				worktree: paths.worktree,
				result,
				fixture: NodePath.basename(file),
				ms: { total: Math.round(performance.now() - waitStarted) },
			})
		try {
			await fixtures.runFixture({ ...runner, file })
			await runner.untilReady(true)
			// Still in its turn: a fixture waiting for it must not have its programs trimmed, or its
			// stack file rewritten, by this one.
			const shape = readStackShape(paths.stack)
			if (shape) {
				NodeFS.writeFileSync(
					paths.stack,
					`${JSON.stringify({ ...shape, fixture: file }, null, '\t')}\n`,
				)
			}
			// The runner stops what its mode leaves out. For its first fixture it does so itself.
			if (!first) await runner.applied()
		} catch (error) {
			record('failed')
			runnerLog('error', error instanceof Error ? error.message : String(error))
			// A runner whose first fixture fails stops its stack.
			if (!first) {
				runnerLog(
					'info',
					'The stack stays up as far as the fixture got. Applying again starts over.',
				)
			}
			process.exitCode = 1
			return
		} finally {
			await endTurn()
		}
		record('ok')
		const status = await runner.current()
		// The runner prints this for its first fixture itself.
		if (!first) printStatus(paths, status)
		if (status.apps.length > 0) {
			runnerLog('info', 'Tabs keep their URLs. Reload an open one to see the new data.')
		}
	} finally {
		await runner.close()
	}
}

/**
 * `stop <name>`, `rs <name>` and `app [name|+]`: asks the runner, which answers once the program
 * is there. `app` names an App, or leaves the runner to pick the next one that is down.
 */
async function sendProgramCommand(
	paths: WorktreePaths,
	command: 'stop' | 'rs' | 'app',
	args: ReadonlyArray<string>,
): Promise<void> {
	const [name] = args
	if (args.length > 1) throw new DevRunnerError(`${command} takes one name.`)
	const { label, state } = await Effect.runPromise(
		withRunner(
			paths.data,
			Runner.use(({ rpc }) =>
				Effect.gen(function* () {
					if (command === 'app') return yield* rpc.App({ name })
					const payload = { name: name ?? '' }
					const state = yield* command === 'stop' ? rpc.Stop(payload) : rpc.Restart(payload)
					return { label: payload.name, state }
				}),
			),
		).pipe(
			Effect.catchTags({
				UnknownProgram: ({ known }) =>
					Effect.fail(new DevRunnerError(`${command} takes one of: ${known.join(', ')}`)),
				NoApp: ({ message }) => Effect.fail(new DevRunnerError(message)),
			}),
		),
	)
	const wanted = command === 'stop' ? 'stopped' : 'running'
	if (state !== wanted) {
		throw new DevRunnerError(`${label} is ${state}, not ${wanted}. See ${devLogPath(paths.data)}`)
	}
	runnerLog('info', `${label} ${wanted}`)
}

/** `rebuild`: starts every Core and App that runs again, building first when their Rust changed. */
async function rebuild(paths: WorktreePaths): Promise<void> {
	const status = await Effect.runPromise(withRunner(paths.data, current))
	const labels = Object.keys(status.programs).filter(
		(label) =>
			(label.startsWith('core:') || label.startsWith('app:')) &&
			status.programs[label] !== 'stopped',
	)
	await Promise.all(labels.map((label) => sendProgramCommand(paths, 'rs', [label])))
}

/**
 * `approve [code] [--as <account>]`: approves a Core's sign-in code as that account, as a person
 * does in the App, for `copal login` on a stack whose App is not open. Without a code it takes
 * the one the first Core shows; the account defaults to the stack's first App.
 */
async function approve(paths: WorktreePaths, args: ReadonlyArray<string>): Promise<void> {
	const at = args.indexOf('--as')
	const account = at === -1 ? undefined : args[at + 1]
	const rest = at === -1 ? args : args.filter((_, index) => index !== at && index !== at + 1)
	if (rest.length > 1 || (at !== -1 && !account)) {
		throw new DevRunnerError('approve takes a code and --as <account>, both optional.')
	}
	const runner = await connectRunner(paths)
	try {
		;(await import(fixturesSource(paths, 'packages.ts'))).resolvePackages()
		const approved: { code: string; account: string } = await (
			await import(fixturesSource(paths, 'approve.ts'))
		).approve(runner, { code: rest[0], account })
		runnerLog('info', `Approved ${approved.code} as ${approved.account}.`)
	} finally {
		await runner.close()
	}
}

/** A file of the fixture kit, imported where the runner needs its helpers. */
function fixturesSource(paths: WorktreePaths, file: string): string {
	return NodeURL.pathToFileURL(NodePath.join(paths.worktree, 'packages', 'fixtures', 'src', file))
		.href
}

/** Stops the dev runner of this checkout, and everything it started. */
async function down(paths: WorktreePaths): Promise<void> {
	const asked = await Effect.runPromise(
		Effect.option(
			withRunner(
				paths.data,
				Effect.gen(function* () {
					const status = yield* current
					const { rpc } = yield* Runner
					// Both end as the runner does, once it has stopped everything it started, and the
					// client tells that as an interruption.
					yield* rpc.Quit().pipe(Effect.exit)
					yield* statuses.pipe(Stream.runDrain, Effect.exit)
					return status
				}),
			),
		),
	)
	if (Option.isSome(asked)) {
		runnerLog('info', `stopped PID ${asked.value.pid}`)
		return
	}
	// A runner that does not answer: one stuck, or killed with its PID now another process's.
	const runtime = readLiveRuntime(paths)
	if (!runtime?.pid || !readRunner(paths)) {
		if (runtime) writeRuntimeFile(paths, stoppedRuntime(runtime))
		runnerLog('info', 'not running')
		return
	}
	if (process.platform === 'win32') {
		NodeChildProcess.spawnSync('taskkill', ['/PID', String(runtime.pid), '/T', '/F'], {
			stdio: 'ignore',
			windowsHide: true,
		})
	} else {
		// The runner stops its own children on SIGTERM.
		process.kill(runtime.pid, 'SIGTERM')
	}
	const pid = runtime.pid
	const gone = await Effect.runPromise(
		Effect.sync(() => processIsRunning(pid)).pipe(
			Effect.repeat({
				schedule: Schedule.spaced('200 millis'),
				until: (running) => !running,
				times: 50,
			}),
			Effect.map((running) => !running),
		),
	)
	if (!gone) {
		runnerLog('error', `PID ${pid} did not stop.`)
		process.exitCode = 1
		return
	}
	writeRuntimeFile(paths, stoppedRuntime(runtime))
	runnerLog('info', `stopped PID ${pid}`)
}

function printPlan(input: {
	readonly branch: string
	readonly paths: WorktreePaths
	readonly ports: DevPorts
	/** Absent when the Apps and Cores wait for a fixture. */
	readonly shape: StackShape | undefined
	readonly source: string
	readonly specs: ReadonlyArray<ProcessSpec>
}): void {
	runnerLog('info', input.branch)
	runnerLog('info', `data ${input.paths.data}`)
	runnerLog('info', `ports from ${input.source}`)
	const labels = input.specs.map((spec) => spec.label)
	if (labels.includes('app-frontend')) runnerLog('info', `App http://localhost:${input.ports.app}`)
	if (labels.includes('backend')) {
		runnerLog('info', `Accounts and sharing http://127.0.0.1:${input.ports.backend} (local)`)
	}
	if (input.shape?.cores) runnerLog('info', `Cores ${input.shape.cores}`)
	if (input.shape?.apps.length) {
		runnerLog('info', `Apps ${input.shape.apps.map((app) => app.name).join(', ')}`)
	}
	runnerLog('info', `processes ${labels.join(', ')}`)
}

const isMain = process.argv[1] && samePath(process.argv[1], NodeURL.fileURLToPath(import.meta.url))
if (isMain) {
	main().catch((error: unknown) => {
		runnerLog('error', error instanceof Error ? error.message : String(error))
		process.exitCode = 1
	})
}
