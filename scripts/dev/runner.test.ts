import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import type { Socket } from 'effect/socket'
import { TestClock } from 'effect/testing'
import { describe, expect, it } from 'vite-plus/test'

import type { ProcessSpec } from '../dev-runner.ts'
import { Runner, statuses, untilReady } from './client.ts'
import { socketPath, type Status } from './protocol.ts'
import {
	type Child,
	type DevRunner,
	Launcher,
	makeRunner,
	type RunnerOptions,
	serve,
} from './runner.ts'

const spec = (label: string): ProcessSpec => ({ args: [], cwd: '.', env: {}, label })

const status: Status = {
	pid: 1,
	branch: 'test',
	dataDir: '.data',
	starting: true,
	ready: false,
	ports: { app: 1420, backend: 8787, core: 16662 },
	programs: {},
	apps: [],
	cores: [],
	source: 'test',
	urls: { app: 'http://localhost:1420', backend: 'http://127.0.0.1:8787' },
}

/**
 * A machine whose programs answer at once and run until the test ends them: `exits` holds one
 * exit code to complete per start, in order.
 */
const fakeLauncher = () => {
	const exits: Array<Deferred.Deferred<number>> = []
	const launcher = Launcher.of({
		prepare: Effect.succeed(true),
		build: () => Effect.succeed(Option.none()),
		spawn: () =>
			Effect.gen(function* () {
				const exit = yield* Deferred.make<number>()
				exits.push(exit)
				return { exit: Deferred.await(exit), write: () => {} } satisfies Child
			}),
		answers: () => Effect.succeed(true),
		pageLoads: () => Effect.succeed(true),
		readStack: Effect.succeed(undefined),
		layout: () => Effect.succeed({ specs: [], apps: [], cores: [] }),
		addApp: () => Effect.die('no Apps here'),
		applyFirstFixture: () => Effect.succeed(0),
		welcome: () => Effect.void,
		command: () => Effect.succeed(false),
		save: () => Effect.void,
	})
	return { launcher, exits }
}

/** A stack with a backend and a frontend, waiting for a fixture: the frontend starts. */
const options = (overrides: Partial<RunnerOptions> = {}): RunnerOptions => ({
	mode: 'all',
	apps: 1,
	hideWindows: true,
	held: false,
	shared: [spec('backend'), spec('app-frontend')],
	status: { ...status, programs: { backend: 'stopped', 'app-frontend': 'stopped' } },
	started: undefined,
	fixture: undefined,
	input: Stream.empty,
	...overrides,
})

/** Runs `test` beside a started runner on a fake machine. */
const withRunner = <A, E, R>(
	runnerOptions: RunnerOptions,
	test: (
		runner: DevRunner,
		exits: ReadonlyArray<Deferred.Deferred<number>>,
	) => Effect.Effect<A, E, R | Scope.Scope>,
) =>
	Effect.gen(function* () {
		const { launcher, exits } = fakeLauncher()
		const runner = yield* makeRunner(runnerOptions).pipe(Effect.provideService(Launcher, launcher))
		yield* runner.start.pipe(Effect.provideService(Launcher, launcher))
		return yield* test(runner, exits)
	}).pipe(Effect.scoped, Effect.provide(Logger.layer([])))

/** As `withRunner`, with the runner on a socket of its own. `connect` opens one more connection. */
const onSocket = <A, E>(
	runnerOptions: RunnerOptions,
	test: (
		runner: DevRunner,
		connect: <B, F>(
			effect: Effect.Effect<B, F, Runner>,
		) => Effect.Effect<B, F | Socket.SocketError>,
	) => Effect.Effect<A, E, Runner | Scope.Scope>,
) =>
	withRunner(runnerOptions, (runner) =>
		Effect.gen(function* () {
			const data = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'dev-runner-'))
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => NodeFS.rmSync(data, { force: true, recursive: true })),
			)
			yield* Layer.build(serve(runner, socketPath(data)))
			const connect = <B, F>(effect: Effect.Effect<B, F, Runner>) =>
				effect.pipe(Effect.provide(Runner.layer(data)))
			return yield* test(runner, connect).pipe(Effect.provide(Runner.layer(data)))
		}),
	).pipe(Effect.runPromise)

/** Runs `effect` until `scope` closes, as a client that goes away. */
const until = <A, E>(scope: Scope.Scope, effect: Effect.Effect<A, E>) =>
	effect.pipe(Effect.forkIn(scope))

describe('dev runner', () => {
	it('pushes its status as it changes, and says when the stack is ready', async () => {
		await onSocket(options(), (runner) =>
			Effect.gen(function* () {
				const frontend = yield* statuses.pipe(
					Stream.map((status) => status.programs['app-frontend']),
					Stream.takeUntil((program) => program === 'running'),
					Stream.runCollect,
				)
				expect(frontend.at(-1)).toBe('running')
				// The backend waits for a fixture, so the frontend serving the page is the whole stack.
				expect((yield* untilReady()).ready).toBe(true)
				// A program going down is pushed too, and the stack is no longer ready.
				yield* runner.stop('app-frontend')
				const after = yield* statuses.pipe(Stream.runHead, Effect.map(Option.getOrThrow))
				expect(after.programs['app-frontend']).toBe('stopped')
			}),
		)
	})

	it('stops a held stack once the command holding it disconnects', async () => {
		await onSocket(options({ held: true }), (runner, connect) =>
			Effect.gen(function* () {
				const holder = yield* Scope.make()
				const held = yield* Deferred.make<void>()
				yield* until(
					holder,
					connect(
						Runner.use(({ rpc }) =>
							rpc.Hold().pipe(Stream.runForEach(() => Deferred.succeed(held, undefined))),
						),
					),
				)
				yield* Deferred.await(held)
				expect(yield* Deferred.isDone(runner.exit)).toBe(false)
				// Its connection closes as a process that ends does, however it ends.
				yield* Scope.close(holder, Exit.void)
				expect(yield* Deferred.await(runner.exit)).toBe(0)
			}),
		)
	})

	it('hands the fixture turn on once the client holding it disconnects', async () => {
		await onSocket(options(), (_, connect) =>
			Effect.gen(function* () {
				/** One fixture's turn, its answers in a queue, until `scope` closes. */
				const turn = (scope: Scope.Scope) =>
					Effect.gen(function* () {
						const answers = yield* Queue.unbounded<string>()
						yield* until(
							scope,
							connect(
								Runner.use(({ rpc }) =>
									rpc.Turn().pipe(Stream.runForEach((turn) => Queue.offer(answers, turn))),
								),
							),
						)
						return answers
					})
				const firstScope = yield* Scope.make()
				const first = yield* turn(firstScope)
				expect(yield* Queue.take(first)).toBe('granted')
				const second = yield* turn(yield* Scope.make())
				expect(yield* Queue.take(second)).toBe('waiting')
				yield* Scope.close(firstScope, Exit.void)
				expect(yield* Queue.take(second)).toBe('granted')
			}),
		)
	})

	it('starts a program that exits again, waiting twice as long each time, and gives up after five', async () => {
		await withRunner(
			options({ shared: [spec('worker')], status: { ...status, programs: { worker: 'stopped' } } }),
			(runner, exits) =>
				Effect.gen(function* () {
					const state = (program: string) =>
						runner.whenStatus((status) => status.programs.worker === program)
					for (const [index, wait] of [750, 1_500, 3_000, 6_000].entries()) {
						yield* state('running')
						yield* Deferred.succeed(exits[index]!, 1)
						yield* state('starting')
						yield* TestClock.adjust(wait - 1)
						// Not yet: one start per exit, after its wait.
						expect(exits).toHaveLength(index + 1)
						yield* TestClock.adjust(1)
					}
					yield* state('running')
					yield* Deferred.succeed(exits[4]!, 1)
					yield* state('failed')
					expect(exits).toHaveLength(5)
				}),
		).pipe(Effect.provide(TestClock.layer()), Effect.runPromise)
	})
})
