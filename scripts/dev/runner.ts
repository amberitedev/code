// The dev runner: starts a stack's programs, keeps them running, and serves its status and
// commands on the checkout's socket (protocol.ts). What it needs from the machine, such as
// building and spawning a program, comes from `Launcher`, so tests run it on fakes.

import * as NodePath from 'node:path'

import { NodeSocketServer } from '@effect/platform-node'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as FiberMap from 'effect/FiberMap'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import * as References from 'effect/References'
import * as Schedule from 'effect/Schedule'
import type * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { RpcSerialization, RpcServer } from 'effect/rpc'

import type { ProcessSpec, StackShape } from '../dev-runner.ts'
import { DevRunnerRpcs, NoApp, type ProgramState, type Status, UnknownProgram } from './protocol.ts'

// A program that exits on its own is started again, waiting twice as long each time. After this
// many exits inside the window it stays down until someone runs `rs <name>`.
const RESTART_FAILURE_LIMIT = 5
const RESTART_FAILURE_WINDOW_MS = 60_000
const RESTART_FIRST_WAIT_MS = 750
/** How long a runner started `--held` waits for the command that started it to hold it. */
const HOLD_WAIT = '1 minute'
/** What a person types into the runner most, shown once the stack is ready. */
export const COCKPIT_COMMANDS =
	'app [name|+], stop <name>, tab [name], fixture <name>, reset, rebuild, approve'

/** The App's page does not compile, so it will never load. */
export class PageError extends Data.TaggedError('PageError')<{ readonly message: string }> {}

/** Something the machine could not do, said for the runner's log. */
export class LaunchError extends Data.TaggedError('LaunchError')<{ readonly message: string }> {}

/** A program the runner started. */
export interface Child {
	/** Its exit code, once it has exited. */
	readonly exit: Effect.Effect<number>
	/** Writes one line to its input. */
	readonly write: (line: string) => void
}

type App = Status['apps'][number]
type Core = Status['cores'][number]

export class Launcher extends Context.Service<
	Launcher,
	{
		/**
		 * The folder with the App and Core for this checkout's current Rust, built first when there is
		 * none. None when they did not build. `label` is who asked, for the log.
		 */
		readonly build: (label: string) => Effect.Effect<Option.Option<string>>
		/** Runs a program until the scope closes, which stops it and everything it started. */
		readonly spawn: (
			spec: ProcessSpec,
			program: string | undefined,
		) => Effect.Effect<Child, never, Scope.Scope>
		/** Whether a program answers. One with nothing to ask answers once it runs. */
		readonly answers: (label: string, status: Status) => Effect.Effect<boolean>
		/** Whether the frontend serves the App's page. */
		readonly pageLoads: (status: Status) => Effect.Effect<boolean, PageError>
		/** The stack file a fixture last wrote, if any. */
		readonly readStack: Effect.Effect<StackShape | undefined, LaunchError>
		/** The programs of `shape`'s Cores and Apps and where each answers, their folders made. */
		readonly layout: (
			shape: StackShape,
			hidden: (label: string) => boolean,
		) => Effect.Effect<
			{
				readonly specs: ReadonlyArray<ProcessSpec>
				readonly apps: ReadonlyArray<App>
				readonly cores: ReadonlyArray<Core>
			},
			LaunchError
		>
		/** One more App in the stack file, signed in to a new account, its folder filled. */
		readonly addApp: (
			status: Status,
			hidden: (label: string) => boolean,
		) => Effect.Effect<{ readonly spec: ProcessSpec; readonly app: App }, LaunchError>
		/** Applies the runner's first fixture, as `vp run fixture` would, to its exit code. */
		readonly applyFirstFixture: (name: string) => Effect.Effect<number>
		/** Says where the stack is once it is first ready. `ms` is how long that took, when timed. */
		readonly welcome: (status: Status, ms: number | undefined) => Effect.Effect<void>
		/** A terminal command the runner does not know itself, such as `tab`. False when none is. */
		readonly command: (line: string, status: Status) => Effect.Effect<boolean>
		/** Writes the status where the dev shell and `core-cli` read it. `stopped` once the runner ends. */
		readonly save: (status: Status, stopped: boolean) => Effect.Effect<void>
	}
>()('amberite/dev/Launcher') {}

/** What a stack's programs share when they start together. */
interface Start {
	/** The Rust programs, looked up once: asking takes a while, and each would get the same answer. */
	readonly built: ReturnType<Launcher['Service']['build']>
	/** Awaited after the build and before the first run. */
	readonly gate: Effect.Effect<void>
}

export interface RunnerOptions {
	/** `app` leaves the Cores stopped, `core` the Apps and the frontend. */
	readonly mode: 'all' | 'app' | 'core'
	/** How many of the stack's Apps run, from the first. The rest wait for `app`. */
	readonly apps: number
	readonly hideWindows: boolean
	/** Stops once the command that started it lets go of it. */
	readonly held: boolean
	/** The programs every stack runs beside its Cores and Apps. */
	readonly shared: ReadonlyArray<ProcessSpec>
	readonly status: Status
	/** The stack to start on the checkout's data. Without one the Cores and Apps wait for a fixture. */
	readonly started: StackShape | undefined
	/** Applied as the runner's first start. */
	readonly fixture: string | undefined
	/** Lines typed into the runner's terminal. */
	readonly input: Stream.Stream<string>
}

/** Whether a program is one of the stack's Apps and Cores, which change with the stack file. */
const isStackLabel = (label: string) => label.startsWith('app:') || label.startsWith('core:')
/** The programs readiness waits for. */
const servesStack = (label: string) =>
	label === 'backend' || label === 'app-frontend' || isStackLabel(label)
/** Changes whenever what readiness depends on does. */
const readinessKey = (status: Status) =>
	JSON.stringify([
		status.stackId,
		Object.entries(status.programs)
			.filter(([label]) => servesStack(label))
			.sort(([left], [right]) => left.localeCompare(right)),
	])

/** The runner's state and commands. `exit` completes with the exit code once it should stop. */
export const makeRunner = Effect.fnUntraced(function* (options: RunnerOptions) {
	const launcher = yield* Launcher
	const state = yield* SubscriptionRef.make(options.status)
	const fibers = yield* FiberMap.make<string>()
	/** Commands that change programs run one at a time, in the order they came. */
	const commands = yield* Semaphore.make(1)
	/** One fixture at a time replaces the stack's data. */
	const turn = yield* Semaphore.make(1)
	const exit = yield* Deferred.make<number>()
	const holds = yield* Ref.make(0)
	const firstHold = yield* Deferred.make<void>()
	const specs = new Map(options.shared.map((spec) => [spec.label, spec]))
	/** Apps the person brought up with `app` beyond what the mode runs, until they stop them. */
	const shown = new Set<string>()
	/** Apps whose window was kept hidden when they last started. */
	const startedHidden = new Set<string>()
	const children = new Map<string, Child>()

	/** Every change goes through here: one that readiness depends on also clears `ready`. */
	const update = (change: (status: Status) => Status) =>
		SubscriptionRef.update(state, (status) => {
			const next = change(status)
			return next.ready && readinessKey(next) !== readinessKey(status)
				? { ...next, ready: false }
				: next
		})
	const setProgram = (label: string, program: ProgramState | undefined) =>
		update((status) => {
			if (status.programs[label] === program) return status
			const { [label]: _, ...programs } = status.programs
			return { ...status, programs: program ? { ...programs, [label]: program } : programs }
		})
	const current = SubscriptionRef.get(state)
	/** The first status, now or later, that `done` accepts. */
	const whenStatus = (done: (status: Status) => boolean) =>
		SubscriptionRef.changes(state).pipe(
			Stream.filter(done),
			Stream.runHead,
			Effect.map(Option.getOrThrow),
		)
	const quit = (code: number) => Deferred.succeed(exit, code).pipe(Effect.asVoid)

	/**
	 * Whether a program runs in this mode, out of a stack with `apps` Apps. Everything else stops
	 * once a fixture is applied, and an App that is not wanted runs hidden while one is.
	 */
	const wanted = (label: string, apps: number): boolean => {
		if (shown.has(label)) return true
		// The frontend only serves the Apps.
		if (label === 'app-frontend') {
			return Array.from({ length: apps }, (_, index) => wanted(`app:${index + 1}`, apps)).some(
				Boolean,
			)
		}
		if (label.startsWith('app:')) {
			return options.mode !== 'core' && Number(label.slice('app:'.length)) <= options.apps
		}
		if (label.startsWith('core:')) return options.mode !== 'app'
		return true
	}
	const hidden = (label: string) =>
		options.hideWindows || !wanted(label, SubscriptionRef.getUnsafe(state).apps.length)

	/** Waits until a program answers. */
	const untilAnswers = (label: string) =>
		current.pipe(
			Effect.flatMap((status) => launcher.answers(label, status)),
			Effect.flatMap((answers) => (answers ? Effect.void : Effect.fail('not yet'))),
			Effect.retry(Schedule.spaced('250 millis')),
		)

	/** One run of a program, to its exit code. None when it did not build. */
	const attempt = Effect.fn('DevRunner.attempt')(function* (
		spec: ProcessSpec,
		start: Start | undefined,
	) {
		const label = spec.label
		yield* setProgram(label, 'starting')
		let program: string | undefined
		if (spec.program) {
			yield* update((status) => ({ ...status, buildFailed: undefined }))
			const built = yield* start?.built ?? launcher.build(label)
			if (Option.isNone(built)) {
				yield* update((status) => ({ ...status, buildFailed: label }))
				yield* setProgram(label, 'failed')
				yield* Effect.logError(`${label} did not build. Use rs ${label} after fixing it.`)
				return Option.none()
			}
			program = NodePath.join(built.value, spec.program)
		}
		if (start) yield* start.gate
		if (label.startsWith('app:')) {
			// The App loads its page once, so the frontend has to be serving before it starts.
			const frontend = specs.get('app-frontend')
			if (frontend && (yield* current).programs[frontend.label] === 'stopped') {
				yield* startProgram(frontend)
			}
			yield* whenStatus((status) => status.programs['app-frontend'] === 'running')
			if (hidden(label)) startedHidden.add(label)
			else startedHidden.delete(label)
		}
		const code = yield* Effect.scoped(
			Effect.gen(function* () {
				const child = yield* launcher.spawn(spec, program)
				children.set(label, child)
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => children.get(label) === child && children.delete(label)),
				)
				if (label.startsWith('core:') && program) {
					const coreCli = program
					yield* update((status) => ({ ...status, coreCli }))
				}
				yield* untilAnswers(label).pipe(
					Effect.andThen(setProgram(label, 'running')),
					Effect.forkScoped,
				)
				return yield* child.exit
			}),
		)
		return Option.some(code)
	})

	/**
	 * Runs a program and starts it again when it exits on its own. `start` is for its first run
	 * alone. One program that cannot start never takes the others down.
	 */
	const supervise = Effect.fn('DevRunner.supervise')(
		function* (spec: ProcessSpec, start?: Start) {
			const label = spec.label
			let exits: ReadonlyArray<number> = []
			for (let first = true; ; first = false) {
				const code = yield* attempt(spec, first ? start : undefined)
				if (Option.isNone(code)) return
				// A person closing an App's window asked for it to stop.
				if (label.startsWith('app:') && code.value === 0) {
					shown.delete(label)
					yield* setProgram(label, 'stopped')
					yield* Effect.logInfo(`${label} closed. Use ${startHint(label)} to start it again.`)
					return
				}
				const now = yield* Clock.currentTimeMillis
				exits = [...exits, now].filter((time) => now - time < RESTART_FAILURE_WINDOW_MS)
				if (exits.length >= RESTART_FAILURE_LIMIT) {
					yield* setProgram(label, 'failed')
					yield* Effect.logError(
						`${label} exited ${RESTART_FAILURE_LIMIT} times in a minute and stays down. Use rs ${label} after fixing it.`,
					)
					return
				}
				const wait = RESTART_FIRST_WAIT_MS * 2 ** (exits.length - 1)
				yield* setProgram(label, 'starting')
				yield* Effect.logWarning(
					`${label} exited with code ${code.value}; starting it again in ${wait} ms.`,
				)
				yield* Effect.sleep(wait)
			}
		},
		Effect.catchDefect((defect) =>
			Effect.logError(`${spec.label} failed: ${String(defect)}`).pipe(
				Effect.andThen(setProgram(spec.label, 'failed')),
			),
		),
	)

	const startProgram = (spec: ProcessSpec, start?: Start): Effect.Effect<void> =>
		FiberMap.run(fibers, spec.label, supervise(spec, start)).pipe(Effect.asVoid)

	/** Stops a program on purpose: it stays down until `rs`. Returns once it has exited. */
	const stopProgram = Effect.fn('DevRunner.stopProgram')(function* (label: string) {
		yield* FiberMap.remove(fibers, label)
		// Only now: whoever waits on this state is about to replace the program's files.
		if (specs.has(label)) yield* setProgram(label, 'stopped')
	})

	/** Returns once the old process is gone and the new one is starting. */
	const restart = Effect.fn('DevRunner.restart')(function* (label: string) {
		const spec = specs.get(label)
		if (!spec) return yield* new UnknownProgram({ program: label, known: [...specs.keys()] })
		yield* stopProgram(label)
		yield* Effect.logInfo(`Starting ${label}...`)
		yield* startProgram(spec)
	})

	/** The state a program settles in once it is no longer starting. */
	const settled = (label: string) =>
		whenStatus((status) => status.programs[label] !== 'starting').pipe(
			Effect.map((status) => status.programs[label] ?? 'stopped'),
		)

	/** `backend`, `core:2`, `app:1`, plus `core` for the first Core, a bare number or name for an App. */
	const labelFor = (name: string, status: Status) => {
		if (specs.has(name)) return name
		if (name === 'core') return 'core:1'
		if (name === 'frontend') return 'app-frontend'
		const app = status.apps.find(
			(app) => String(app.index) === name || app.name.toLowerCase() === name.toLowerCase(),
		)
		return app ? `app:${app.index}` : name
	}

	/** The command that starts a program again: `app <name>` for an App, so its window shows. */
	const startHint = (label: string) => {
		const app = SubscriptionRef.getUnsafe(state).apps.find((app) => `app:${app.index}` === label)
		return app ? `app ${app.name}` : `rs ${label}`
	}

	/** Stops everything that holds data, so a fixture can replace that data. */
	const halt = Effect.gen(function* () {
		const labels = [...specs.keys()].filter((label) => label === 'backend' || isStackLabel(label))
		yield* Effect.forEach(labels, stopProgram, { concurrency: 'unbounded', discard: true })
		yield* update((status) => ({ ...status, buildFailed: undefined }))
		yield* Effect.logInfo('Backend, Cores and Apps stopped for a fixture.')
	})

	/**
	 * Starts the Apps and Cores `shape` names, replacing the ones that ran before. With `leave`,
	 * what the mode leaves out stays stopped. `prebuilt` is the programs' folder, when just built.
	 */
	const startStack = Effect.fn('DevRunner.startStack')(function* (
		shape: StackShape,
		leave = false,
		prebuilt?: Option.Option<string>,
	) {
		yield* halt
		for (const label of [...specs.keys()].filter(isStackLabel)) {
			specs.delete(label)
			yield* setProgram(label, undefined)
		}
		for (const label of shown) {
			if (Number(label.slice('app:'.length)) > shape.apps.length) shown.delete(label)
		}
		const layout = yield* launcher.layout(shape, hidden)
		const starting = layout.specs.filter((spec) => !leave || wanted(spec.label, shape.apps.length))
		for (const spec of layout.specs) specs.set(spec.label, spec)
		yield* update((status) => ({
			...status,
			// Not `stopped` unless left out: readiness leaves a stopped program out.
			programs: {
				...status.programs,
				...Object.fromEntries(
					layout.specs.map((spec) => [
						spec.label,
						starting.includes(spec) ? ('starting' as const) : ('stopped' as const),
					]),
				),
			},
			stackId: shape.id,
			apps: layout.apps,
			cores: layout.cores,
		}))
		const backend = specs.get('backend')
		if (backend) yield* startProgram(backend)
		// An App signs in once as it starts and a Core asks for its pairing code as it starts, so
		// the backend has to answer before either runs; their build goes on meanwhile.
		const gate = backend
			? whenStatus((status) => status.programs.backend === 'running').pipe(Effect.asVoid)
			: Effect.void
		// In a fiber of its own, so stopping one program never takes the build from the others.
		const built =
			prebuilt || !starting.some((spec) => spec.program)
				? Effect.succeed(prebuilt ?? Option.none())
				: Fiber.join(yield* launcher.build('stack').pipe(Effect.forkDetach))
		for (const spec of starting) yield* startProgram(spec, { built, gate })
	})

	/** Reads the stack file a fixture just wrote and starts it. */
	const startSavedStack = Effect.gen(function* () {
		const shape = yield* launcher.readStack
		if (!shape) return yield* Effect.logWarning('No stack to start: stack.json is missing.')
		yield* startStack(shape)
	})

	/** Stops what the mode leaves out, once a fixture that needed every program is applied. */
	const trim = Effect.gen(function* () {
		const { apps } = yield* current
		const labels = [...specs.keys()].filter((label) => !wanted(label, apps.length))
		yield* Effect.forEach(labels, stopProgram, { concurrency: 'unbounded', discard: true })
	})

	/** `app +`: one more App, signed in to a new account, kept in the stack file for later starts. */
	const addApp = Effect.gen(function* () {
		const { spec, app } = yield* launcher.addApp(yield* current, hidden)
		specs.set(spec.label, spec)
		yield* update((status) => ({
			...status,
			apps: [...status.apps, app],
			programs: { ...status.programs, [spec.label]: 'stopped' },
		}))
		shown.add(spec.label)
		yield* Effect.logInfo(`${spec.label} is ${app.name}, a new account. Starting it...`)
		yield* startProgram(spec)
		return spec.label
	}).pipe(Effect.mapError(({ message }) => new NoApp({ message })))

	/** `app [name]`: starts an App with its window, the next one that is down when none is named. */
	const show = Effect.fn('DevRunner.show')(function* (name: string | undefined) {
		if (name === '+') return yield* addApp
		const status = yield* current
		// A start decides on its window as it spawns, by then with the App in `shown`. With
		// every window hidden, an App that runs is as up as it gets.
		const up = (label: string) =>
			status.programs[label] === 'starting' ||
			(status.programs[label] === 'running' && (options.hideWindows || !startedHidden.has(label)))
		const label = name
			? labelFor(name, status)
			: status.apps.map((app) => `app:${app.index}`).find((label) => !up(label))
		if (!label?.startsWith('app:') || !specs.has(label)) {
			const apps = status.apps.map((app) => `${app.index} (${app.name})`).join(', ')
			return yield* new NoApp({
				message: name ? `No App is named ${name}. Apps: ${apps}` : `Every App is up: ${apps}`,
			})
		}
		shown.add(label)
		if (up(label)) {
			yield* Effect.logInfo(`${label} is already up.`)
			return label
		}
		yield* restart(label).pipe(Effect.orDie)
		return label
	})

	/** `stop <name>`, said in the log. Stays down until `rs`. */
	const stopNamed = Effect.fn('DevRunner.stopNamed')(function* (name: string) {
		const label = labelFor(name, yield* current)
		if (!specs.has(label)) {
			return yield* new UnknownProgram({ program: name, known: [...specs.keys()] })
		}
		shown.delete(label)
		yield* stopProgram(label)
		yield* Effect.logInfo(`${label} stopped. Use ${startHint(label)} to start it again.`)
		return (yield* current).programs[label] ?? 'stopped'
	})

	/** A line typed into the runner's terminal. */
	const typed = Effect.fn('DevRunner.typed')(
		function* (line: string) {
			const command = line.trim()
			if (!command) return
			if (command === 'quit') return yield* quit(0)
			const status = yield* current
			const program = /^(rs|stop)\s+(\S+)$/i.exec(command)
			if (program) {
				const name = program[2]!.toLowerCase()
				return yield* program[1]!.toLowerCase() === 'stop'
					? commands.withPermit(stopNamed(name)).pipe(Effect.asVoid)
					: commands.withPermit(restart(labelFor(name, status)))
			}
			const app = /^app(?:\s+(\S+))?$/i.exec(command)
			if (app) return yield* commands.withPermit(show(app[1]?.toLowerCase())).pipe(Effect.asVoid)
			const core = /^core\s+(.+)$/i.exec(command)
			if (core) {
				const child = children.get('core:1')
				if (child) child.write(core[1]!)
				else yield* Effect.logWarning('Core is not running.')
				return
			}
			if (command === 'rebuild') {
				const labels = [...specs.keys()].filter(
					(label) => isStackLabel(label) && status.programs[label] !== 'stopped',
				)
				return yield* commands.withPermit(Effect.forEach(labels, restart, { discard: true }))
			}
			if (command === 'help') {
				yield* Effect.logInfo(`Commands: ${COCKPIT_COMMANDS}, shell, logs, status, rs <name>, quit`)
				return yield* Effect.logInfo(
					'app + adds an App with a new account. A name is backend, core:1, app:2 or an account.',
				)
			}
			if (!(yield* launcher.command(command, status))) {
				yield* Effect.logWarning(`Unknown command ${command}. Type help for available commands.`)
			}
		},
		Effect.catchTags({
			UnknownProgram: ({ program: name, known }) =>
				Effect.logWarning(`Nothing here is named ${name}. Running: ${known.join(', ')}`),
			NoApp: ({ message }) => Effect.logWarning(message),
		}),
	)

	/** For a runner started `--held`: it stops once every hold has ended. */
	const hold = Stream.unwrap(
		Effect.acquireRelease(
			Ref.update(holds, (count) => count + 1).pipe(
				Effect.andThen(Deferred.succeed(firstHold, undefined)),
			),
			() =>
				Ref.updateAndGet(holds, (count) => count - 1).pipe(
					Effect.flatMap((count) =>
						count === 0 && options.held
							? Effect.logInfo('The command that held this stack has ended. Stopping it.').pipe(
									Effect.andThen(quit(0)),
								)
							: Effect.void,
					),
				),
		).pipe(Effect.as(Stream.concat(Stream.succeed('held' as const), Stream.never))),
	)

	/** A fixture's turn: held until the stream ends, however its client went away. */
	const fixtureTurn = Stream.unwrap(
		Effect.gen(function* () {
			const granted = Stream.concat(Stream.succeed('granted' as const), Stream.never)
			const free = yield* Effect.acquireRelease(turn.takeIfAvailable(1), (taken) =>
				taken ? turn.release(1) : Effect.void,
			)
			if (free) return granted
			return Stream.concat(
				Stream.succeed('waiting' as const),
				Stream.unwrap(turn.takeScoped(1).pipe(Effect.as(granted))),
			)
		}),
	)

	/**
	 * Keeps `ready` true exactly while everything meant to run answers and the frontend, when it
	 * runs, serves the App's page. Asks again only when a program changes.
	 */
	const readiness = Effect.gen(function* () {
		const status = yield* current
		const key = readinessKey(status)
		const expected = Object.entries(status.programs).filter(
			([label, program]) => servesStack(label) && program !== 'stopped',
		)
		if (!expected.every(([, program]) => program === 'running')) return
		if (expected.some(([label]) => label === 'app-frontend')) {
			yield* launcher.pageLoads(status).pipe(
				Effect.tapError(({ message }) =>
					Effect.gen(function* () {
						// The frontend picks up a fix by itself.
						if ((yield* current).pageError === message) return
						yield* update((status) => ({ ...status, pageError: message }))
						yield* Effect.logError(message)
					}),
				),
				Effect.flatMap((loads) => (loads ? Effect.void : Effect.fail('not yet'))),
				Effect.retry(Schedule.spaced('500 millis')),
			)
		}
		yield* update((status) =>
			readinessKey(status) === key ? { ...status, ready: true, pageError: undefined } : status,
		)
	})

	/** Stops the stack, saying why it can never become ready. */
	const fail = (reason: string) => Effect.logError(reason).pipe(Effect.andThen(quit(1)))

	/** Builds, then starts the stack on the checkout's data, or applies the first fixture. */
	const firstStart = Effect.gen(function* () {
		const begun = yield* Clock.currentTimeMillis
		const started = options.started
		for (const spec of options.shared) {
			if (spec.label !== 'backend' && !(started && !wanted(spec.label, started.apps.length))) {
				yield* startProgram(spec)
			}
		}
		// A fixture waits nine minutes for a program, which a cold build outlasts, so build first.
		const built = yield* launcher.build('build')
		if (Option.isNone(built)) {
			return yield* fail('The App and Core did not build. Fix the error above and start dev again.')
		}
		if (started) {
			yield* commands.withPermit(startStack(started, true, built))
			yield* update((status) => ({ ...status, starting: false }))
			const status = yield* whenStatus(
				(status) =>
					status.ready ||
					status.buildFailed !== undefined ||
					Object.values(status.programs).includes('failed'),
			)
			const failed =
				status.buildFailed ??
				Object.keys(status.programs).find((label) => status.programs[label] === 'failed')
			if (failed) return yield* fail(`${failed} did not start, so the stack cannot become ready.`)
			return yield* launcher.welcome(status, (yield* Clock.currentTimeMillis) - begun)
		}
		yield* Effect.logInfo('Backend, Cores and Apps wait for a fixture.')
		if (!options.fixture) return yield* update((status) => ({ ...status, starting: false }))
		if ((yield* launcher.applyFirstFixture(options.fixture)) !== 0) {
			return yield* fail(
				`The ${options.fixture} fixture did not apply, so the stack cannot become ready.`,
			)
		}
		yield* commands.withPermit(trim)
		yield* update((status) => ({ ...status, starting: false }))
		yield* launcher.welcome(yield* current, undefined)
	}).pipe(
		Effect.catchTags({ LaunchError: ({ message }) => fail(message) }),
		Effect.catchDefect((defect) => fail(String(defect))),
	)

	/** Runs everything the runner does beside its commands, until the scope closes. */
	const start = Effect.gen(function* () {
		yield* Effect.addFinalizer(() =>
			current.pipe(Effect.flatMap((status) => launcher.save(status, true))),
		)
		yield* SubscriptionRef.changes(state).pipe(
			Stream.runForEach((status) => launcher.save(status, false)),
			Effect.forkScoped,
		)
		yield* SubscriptionRef.changes(state).pipe(
			Stream.map(readinessKey),
			Stream.changes,
			Stream.switchMap(() => Stream.fromEffect(readiness)),
			Stream.runDrain,
			Effect.forkScoped,
		)
		yield* options.input.pipe(Stream.runForEach(typed), Effect.forkScoped)
		if (options.held) {
			yield* Deferred.await(firstHold).pipe(
				Effect.timeoutOrElse({
					duration: HOLD_WAIT,
					orElse: () =>
						Effect.logError('Nothing held this stack, so it stops.').pipe(Effect.andThen(quit(1))),
				}),
				Effect.forkScoped,
			)
		}
		yield* Effect.forkScoped(firstStart)
	})

	const handlers = DevRunnerRpcs.toLayer({
		Watch: () => SubscriptionRef.changes(state),
		Hold: () => hold,
		Turn: () => fixtureTurn,
		Stop: ({ name }) => commands.withPermit(stopNamed(name)),
		Restart: Effect.fn('DevRunner.Restart')(function* ({ name }) {
			const label = labelFor(name, yield* current)
			// The next command runs while a Rust program builds; the answer waits for the start.
			yield* commands.withPermit(restart(label))
			return yield* settled(label)
		}),
		App: Effect.fn('DevRunner.App')(function* ({ name }) {
			const label = yield* commands.withPermit(show(name))
			return { label, state: yield* settled(label) }
		}),
		Halt: () => commands.withPermit(halt),
		StartStack: () =>
			commands.withPermit(
				startSavedStack.pipe(
					Effect.catchTags({ LaunchError: ({ message }) => Effect.logError(message) }),
				),
			),
		Applied: () => commands.withPermit(trim),
		Quit: () => quit(0),
	})

	return {
		state,
		exit,
		start,
		handlers,
		/** Stops every program. Returns once they have exited. */
		stopAll: FiberMap.clear(fibers),
		/** For tests: what the commands do, without a socket. */
		restart: (label: string) => commands.withPermit(restart(label)),
		stop: (name: string) => commands.withPermit(stopNamed(name)),
		settled,
		whenStatus,
	}
})

export type DevRunner = Effect.Success<ReturnType<typeof makeRunner>>

/** The runner's commands on its socket, until the scope closes. */
export const serve = (runner: DevRunner, path: string) =>
	RpcServer.layer(DevRunnerRpcs).pipe(
		Layer.provide(runner.handlers),
		Layer.provide(RpcServer.layerProtocolSocketServer),
		Layer.provide(RpcSerialization.layerNdjson),
		Layer.provide(NodeSocketServer.layer({ path })),
		// A client that goes away mid-call, as every one does when its process ends, is no error.
		Layer.provide(Layer.succeed(References.UnhandledLogLevel, undefined)),
	)

/** Runs the runner on `path` until something stops it, to its exit code. */
export const run = Effect.fn('DevRunner.run')(function* (options: RunnerOptions, path: string) {
	const runner = yield* makeRunner(options)
	yield* Layer.build(serve(runner, path))
	yield* runner.start
	const code = yield* Deferred.await(runner.exit)
	// Before the socket closes, which is how `down` hears the stack has stopped.
	yield* runner.stopAll
	return code
}, Effect.scoped)
