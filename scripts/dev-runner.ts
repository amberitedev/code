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
import { handoffFile } from '@rsfx/platform-tauri/vite'

import { processIsRunning, programFile, readSharedEnv, recordTiming } from './checkout.ts'
import { askPrewarm, prewarm, runPrewarm } from './prewarm.ts'
import { SCHEMA_STAMP, schemaStamp, writeLocalWranglerConfig } from './wrangler-config.ts'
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
import { startMojang } from './dev/mojang.ts'
import { socketPath, type Status } from './dev/protocol.ts'
import { COCKPIT_COMMANDS, Launcher, LaunchError, PageError, run } from './dev/runner.ts'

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
const RUNNER_FLAGS = ['--hide-windows', '--held', '--open-tabs', '--real-account']
/** `dev app` runs the App side only, `dev core` the Core side only. See [`RunnerInput`]. */
const MODES = ['app', 'core'] as const
/** Set, to the runner's PID, on the fixture a runner applies as its first start. */
const FIRST_APPLY = 'DEV_RUNNER_FIRST_APPLY'
const PORT_PROBE_HOSTS = ['127.0.0.1', '::1'] as const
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
	/** The first App may play as the developer's own saved Minecraft account. */
	readonly realAccount: boolean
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
export type ProcessSpec = {
	readonly args: ReadonlyArray<string>
	/** The file of a Rust program, from the App and Core's build. Without one the arguments go to `vp`. */
	readonly program?: string
	readonly cwd: string
	readonly env: NodeJS.ProcessEnv
	readonly label: string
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

/** An App's own origin, named after its account: its window's and its tab's dev URL. */
const appOrigin = (name: string, vitePort: number) =>
	`http://${name.replaceAll('_', '-')}.localhost:${vitePort}`

/** An App's tab: its origin, where rsfx's dev server hands the page to that App. */
export const appTabUrl = (name: string, vitePort: number) => new URL(appOrigin(name, vitePort)).href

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
	if (command === 'forget-login') {
		NodeFS.rmSync(savedLoginPath(), { force: true })
		runnerLog('info', 'No checkout has your Minecraft login any more.')
		return
	}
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
	if (command === 'test' || command === 'check' || command === 'clippy') {
		process.exitCode = runPrewarm(paths, [command, ...commandArgs])
		return
	}
	if (command !== 'dev') {
		throw new DevRunnerError(
			`Unknown command ${command ?? ''}. Expected dev, fixture, reset, status, app, stop, rs, rebuild, tab, approve, shell, logs, down, forget-login, build, test, check or clippy.`,
		)
	}
	return dev(paths, parseInput(commandArgs))
}

/** `dev`: runs the stack in this process until it ends. See runner.ts. */
async function dev(paths: WorktreePaths, input: RunnerInput): Promise<void> {
	const live = await Effect.runPromise(Effect.option(withRunner(paths.data, current)))
	const pid = Option.getOrUndefined(live)?.pid ?? (await readRunner(paths))?.pid
	if (pid) {
		throw new DevRunnerError(
			`Already running as PID ${pid}. Apply a fixture to it with vp run fixture <name>, or stop it with vp run down.`,
		)
	}
	// Installed now if it is missing: that holds up this process, which later has to answer commands.
	prewarm(paths)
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
	const mojang = await startMojang(NodePath.join(paths.data, 'backend', 'mojang-key.pem'))
	env.DEV_MOJANG_URL = mojang.url
	prepareLocalBackend(paths, env, mojang.key)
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
			const built = sharedBuilds(
				(label: string) => askInStack(paths, ['key'], label, builds),
				(label) => askInStack(paths, ['build'], label, builds),
			)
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
				build: (label) =>
					Effect.promise(() => built(label)).pipe(
						Effect.map((folder) => (stopping ? Option.none() : Option.fromUndefinedOr(folder))),
					),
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
							const corePorts =
								shape.cores === 0 ? [] : [ports.core, ...(await pickFreePorts(shape.cores - 1))]
							const specs = createStackSpecs({
								branch,
								corePorts,
								env,
								hidden,
								paths,
								ports,
								savedLogin: input.realAccount ? savedLoginPath() : undefined,
								shape,
							})
							const apps = shape.apps.map(({ name }, index) => ({
								dataDir: appDataPath(paths, index + 1),
								index: index + 1,
								name,
								tabUrl: appTabUrl(name, ports.app),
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
						try: async (signal) => {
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
							const spec = createStackSpecs({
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
							await (
								await import(fixturesSource(paths, 'downloads.ts'))
							).fillGameFiles(paths.primary, 'app', dataDir)
							// A fixture may have written another stack since this was cancelled.
							signal.throwIfAborted()
							// Only now: an App that could not be prepared is not kept for later starts.
							NodeFS.writeFileSync(paths.stack, `${JSON.stringify(next, null, '\t')}\n`)
							return {
								spec,
								app: { dataDir, index, name, tabUrl: appTabUrl(name, ports.app) },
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
						if (input.realAccount && input.mode !== 'core') {
							runnerLog(
								'info',
								NodeFS.existsSync(savedLoginPath())
									? 'The first App plays as your saved Minecraft account. vp run forget-login forgets it.'
									: 'To play as yourself, sign in to Minecraft in the first App once. Every checkout then uses that login.',
							)
						}
						if (input.hideWindows) return
						runnerLog('info', `Type here: ${COCKPIT_COMMANDS}. help for more.`)
						// The Core's CLI, in a terminal of its own: a key like Ctrl+C there must not reach this one.
						// A stack started without a terminal, as an agent does, opens none.
						if (process.stdin.isTTY && input.mode !== 'app' && status.cores.length > 0) {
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
					stopped
						? Effect.sync(() => writeRuntimeFile(paths, stoppedRuntime(status)))
						: Effect.promise(() => started).pipe(
								Effect.map((started) => writeRuntimeFile(paths, { ...status, started })),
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
 * `dev [app|core] [fixture] [--apps <count|all>] [--hide-windows] [--open-tabs]
 * [--real-account]`, plus `--held` for a command that seeds the stack itself. With windows shown
 * one App runs; hidden, all of them.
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
		realAccount: !hideWindows || rest.includes('--real-account'),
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
		const [command, args] =
			process.platform === 'win32'
				? ['cmd', ['/d', '/s', '/c', `start "" "${tabUrl}"`]]
				: [process.platform === 'darwin' ? 'open' : 'xdg-open', [tabUrl]]
		NodeChildProcess.spawn(command, args, { stdio: 'ignore', windowsVerbatimArguments: true })
			.once('error', (error) => runnerLog('warning', `Could not open ${tabUrl}: ${error.message}`))
			.unref()
	}
}

/**
 * `shell`: a terminal whose `core-cli` is this stack's, beside its first Core. It is PowerShell,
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
		title: 'core-cli dev',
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

/**
 * `build`: gets the App and Core for this checkout's current Rust without starting anything, so
 * a later `dev` finds them ready. `dev` runs it before it starts the Cores and Apps. `--artifact`
 * builds nothing and prints the name CI keeps this build's programs under.
 */
async function buildPrograms(paths: WorktreePaths, args: ReadonlyArray<string>): Promise<void> {
	if (args.some((arg) => arg !== '--artifact')) {
		throw new DevRunnerError('build takes only `--artifact`.')
	}
	if (args.includes('--artifact')) {
		const answer = askPrewarm(paths, ['key'])
		if (answer === undefined) process.exitCode = 1
		else console.log((JSON.parse(answer) as { artifact: string }).artifact)
		return
	}
	process.exitCode = runPrewarm(paths, ['build'])
}

/**
 * Builds once for all that ask while it runs, so a build that fails is not repeated for each program
 * that starts. One that asks after an edit has another key, and gets a build of its own.
 */
export function sharedBuilds<Label>(
	key: (label: Label) => Promise<string | undefined>,
	build: (label: Label) => Promise<string | undefined>,
): (label: Label) => Promise<string | undefined> {
	const running = new Map<string, Promise<string | undefined>>()
	return async (label) => {
		const asked = await key(label)
		if (asked === undefined) return undefined
		const joined = running.get(asked)
		if (joined) return joined
		const built = build(label).finally(() => running.delete(asked))
		running.set(asked, built)
		return built
	}
}

/** What a prewarm command answers, without holding up the runner. `undefined` when it failed. */
async function askInStack(
	paths: WorktreePaths,
	args: ReadonlyArray<string>,
	label: string,
	builds: Set<NodeChildProcess.ChildProcess>,
): Promise<string | undefined> {
	// With this shell's environment, as every other build here: the stack's settings are for running.
	const build = NodeChildProcess.spawn(prewarm(paths), args, {
		cwd: paths.worktree,
		detached: process.platform !== 'win32',
		stdio: ['ignore', 'pipe', 'pipe'],
		windowsHide: true,
	})
	builds.add(build)
	pipeOutput(build.stderr, label, process.stderr)
	let answer = ''
	build.stdout.setEncoding('utf8').on('data', (text: string) => (answer += text))
	const code = await new Promise<number>((resolve) => {
		build.once('error', () => resolve(1))
		build.once('close', (code) => resolve(code ?? 1))
	})
	builds.delete(build)
	return code === 0 ? answer.trim() : undefined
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
			cwd: NodePath.join(input.paths.worktree, 'apps', 'app'),
			env: input.env,
			label: 'app-frontend',
		},
	]
}

/** One program per Core and per App of `shape`, the Cores first. */
export function createStackSpecs(input: {
	readonly branch: string
	/** One per Core, in the stack's order. */
	readonly corePorts: ReadonlyArray<number>
	readonly env: NodeJS.ProcessEnv
	/** Whether an App's window stays hidden, asked each time it starts. */
	readonly hidden: (label: string) => boolean
	readonly paths: WorktreePaths
	readonly ports: DevPorts
	/** The file of the developer's own Minecraft login, when the first App may use it. */
	readonly savedLogin?: string | undefined
	readonly shape: StackShape
}): ReadonlyArray<ProcessSpec> {
	const coreDir = NodePath.join(input.paths.worktree, 'apps', 'core')
	const cores = input.corePorts.slice(0, input.shape.cores).map((port, index) => ({
		args: ['run'],
		program: programFile('core-cli'),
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
		// Everything that differs between runs reaches the App here, so one build serves them all.
		const appDevConfig = {
			backendUrl: `http://127.0.0.1:${input.ports.backend}`,
			authMode: 'dev',
			branch: input.branch,
			credentialNamespace: `${input.branch}:app:${index + 1}`,
			dataDir,
			// Each App hands its dev secret to the tabs on its own host.
			devUrl: appOrigin(name, input.ports.app),
			title: `Modrinth ${name} - ${input.branch}`,
			username: name,
			savedLogin: index === 0 ? input.savedLogin : undefined,
		}
		const label = `app:${index + 1}`
		return {
			// Read as the App starts: its window shows once the person has asked for it.
			get args() {
				const config = { ...appDevConfig, hideWindow: input.hidden(label) }
				return ['--amberite-dev-config', JSON.stringify(config)]
			},
			program: programFile('amberite-app'),
			cwd: NodePath.join(input.paths.worktree, 'apps', 'desktop'),
			env: {
				...input.env,
				RUST_LOG: 'engine=warn,instances=warn,sync=warn,amberite_app=warn,webview=off',
				AMBERITE_CONFIG_DIR: dataDir,
				WEBVIEW2_USER_DATA_FOLDER: NodePath.join(dataDir, 'webview2'),
			},
			label,
		}
	})
	return [...cores, ...apps]
}

/** The developer's own Minecraft login: one per computer, outside every checkout. */
function savedLoginPath(): string {
	const data =
		process.platform === 'win32'
			? process.env.LOCALAPPDATA
			: process.platform === 'darwin'
				? NodePath.join(NodeOS.homedir(), 'Library', 'Application Support')
				: process.env.XDG_DATA_HOME
	const folder = data || NodePath.join(NodeOS.homedir(), '.local', 'share')
	return NodePath.join(folder, 'amberite-dev-login', 'minecraft-login')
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function prepareLocalBackend(
	paths: WorktreePaths,
	env: NodeJS.ProcessEnv,
	mojangKey: string,
): void {
	const ticketKey = localTicketKey(NodePath.join(paths.data, 'backend'))
	const variables = `LOCAL_DEV=true\nLOCAL_DEV_SECRET=${env.LOCAL_DEV_SECRET}\nTICKET_KEY=${ticketKey}\nTEST_MOJANG_KEY=${mojangKey}\n`
	NodeFS.writeFileSync(NodePath.join(paths.data, 'backend', '.dev.vars'), variables, {
		mode: 0o600,
	})
}

/** Brings the backend's database up to the current schema, creating it when it is missing. */
function migrateLocalBackend(paths: WorktreePaths, env: NodeJS.ProcessEnv): void {
	// Asking wrangler takes about 4 seconds even with nothing to apply. The stamp sits in the
	// storage folder, so it goes wherever that folder's data goes.
	const backend = NodePath.join(paths.worktree, 'apps', 'backend')
	const stampPath = NodePath.join(paths.data, 'backend', 'v3', SCHEMA_STAMP)
	const applied = schemaStamp(backend)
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
async function readRunner(paths: WorktreePaths): Promise<RuntimeFile | undefined> {
	const runtime = readLiveRuntime(paths)
	return runtime?.pid && runtime.started && (await processStarted(runtime.pid)) === runtime.started
		? runtime
		: undefined
}

/**
 * When the process with `pid` was created, as the OS reports it, or `undefined` when none runs.
 * Not synchronous: PowerShell can take seconds to start.
 */
function processStarted(pid: number): Promise<string | undefined> {
	const [command, args] =
		process.platform === 'win32'
			? ([
					'powershell.exe',
					[
						'-NoProfile',
						'-Command',
						`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate.ToFileTimeUtc()`,
					],
				] as const)
			: (['ps', ['-o', 'lstart=', '-p', String(pid)]] as const)
	return new Promise((resolve) =>
		NodeChildProcess.execFile(
			command,
			args,
			{ encoding: 'utf8', windowsHide: true },
			(error, stdout) => resolve((!error && stdout.trim()) || undefined),
		),
	)
}

/** Whether a program answers: its port is open, or an App's rsfx dev server is. */
async function programAnswers(label: string, status: Status): Promise<boolean> {
	if (label === 'backend') return portIsOpen(status.ports.backend)
	if (label === 'app-frontend') return portIsOpen(status.ports.app)
	const core = status.cores.find((core) => `core:${core.index}` === label)
	if (core) return portIsOpen(Number(new URL(core.url).port))
	const app = status.apps.find((app) => `app:${app.index}` === label)
	return app ? appAnswers(app.tabUrl) : true
}

/**
 * Whether an App answers: the dev server rsfx runs beside it, which its tabs connect to, is open
 * on the port its handoff file names.
 */
async function appAnswers(tabUrl: string): Promise<boolean> {
	const page = new URL(tabUrl)
	try {
		const handoff: unknown = JSON.parse(
			NodeFS.readFileSync(handoffFile(page.hostname, Number(page.port)), 'utf8'),
		)
		return isRecord(handoff) && typeof handoff.port === 'number' && portIsOpen(handoff.port)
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
const waitUntilReady = (data: string) => {
	let tries = 0
	return withRunner(data, current).pipe(
		// A `dev` started a moment ago has not opened its socket yet, or waits for setup first.
		Effect.retry({
			schedule: Schedule.spaced('500 millis'),
			while: () => setupIsRunning(data) || tries++ < 60,
		}),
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
}

/** Whether setup-worktree.ts is installing in the checkout with this data folder. */
function setupIsRunning(data: string): boolean {
	try {
		const setup: unknown = JSON.parse(
			NodeFS.readFileSync(NodePath.join(data, 'setup.json'), 'utf8'),
		)
		if (!isRecord(setup) || setup.status !== 'running' || typeof setup.pid !== 'number')
			return false
		// As long as setup-worktree.ts itself believes a PID.
		const recent = Date.now() - Date.parse(String(setup.startedAt)) < 30 * 60_000
		return recent && processIsRunning(setup.pid)
	} catch {
		return false
	}
}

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
 * does in the App, for `core-cli login` on a stack whose App is not open. Without a code it takes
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
	if (!runtime?.pid || !(await readRunner(paths))) {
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
