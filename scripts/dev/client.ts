// Talking to a checkout's running dev runner: its status as it changes, and its commands. Every
// command but `dev` is a client of the runner's socket. See protocol.ts.

import * as NodePath from 'node:path'

import { NodeSocket } from '@effect/platform-node'
import * as Console from 'effect/Console'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Predicate from 'effect/Predicate'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { DevRunnerRpcs, type ProgramState, socketPath, type Status } from './protocol.ts'

export const NOT_RUNNING = 'No stack is running. Start one with: vp run dev [fixture]'
/** Stays under the ten minute limit agent shells put on a foreground command. */
const READY_WAIT = '9 minutes'

/** Why a command could not finish, in words for the person who ran it. */
export class DevError extends Schema.TaggedError<DevError>()('DevError', {
	message: Schema.String,
}) {}

/** The stack is still starting when a wait gives up: slow, such as a cold build, not failed. */
class StillStarting extends Schema.TaggedError<StillStarting>()('StillStarting', {
	message: Schema.String,
}) {}

export function devLogPath(data: string): string {
	return NodePath.join(data, 'dev.log')
}

export const devtoolsUrl = (status: Status) => `http://127.0.0.1:${status.ports.devtools}`

/** The runner of one checkout, reached through its socket. */
export class Runner extends Context.Service<
	Runner,
	{
		readonly data: string
		readonly rpc: RpcClient.FromGroup<typeof DevRunnerRpcs, RpcClientError.RpcClientError>
	}
>()('@modrinth/monorepo/scripts/dev/client/Runner') {
	static readonly layer = (data: string) =>
		Layer.effect(
			Runner,
			Effect.map(RpcClient.make(DevRunnerRpcs), (rpc) => ({ data, rpc })),
		).pipe(
			// The runner stalls for seconds while it hashes a build's inputs, so a late pong is no sign
			// it is gone. Its connection closing is, and that is told at once on one machine.
			Layer.provide(RpcClient.layerProtocolSocket({ pingTimeout: '1 hour' })),
			Layer.provide(RpcSerialization.layerNdjson),
			Layer.provide(NodeSocket.layerNet({ path: socketPath(data) })),
		)
}

const stopped = (data: string) =>
	new DevError({ message: `The dev stack stopped. See ${devLogPath(data)}` })

/** The status now, then each change. Fails once the runner is gone. */
export const statuses = Stream.unwrap(
	Runner.useSync(({ data, rpc }) => rpc.Watch().pipe(Stream.mapError(() => stopped(data)))),
)

/** The status now, or `NOT_RUNNING` when no runner answers. */
export const current = statuses.pipe(
	Stream.runHead,
	Effect.flatMap(Effect.fromOption),
	Effect.mapError(() => new DevError({ message: NOT_RUNNING })),
)

/** Runs `effect` against the runner of `data`. A connection that fails is a stack not running. */
export const withRunner = <A, E>(data: string, effect: Effect.Effect<A, E, Runner>) =>
	effect.pipe(
		Effect.provide(Runner.layer(data)),
		Effect.catchIf(
			(error) =>
				Predicate.isTagged(error, 'SocketError') || Predicate.isTagged(error, 'RpcClientError'),
			() => Effect.fail(new DevError({ message: NOT_RUNNING })),
		),
		Effect.scoped,
	)

/**
 * The first status that `done` accepts. Fails when a Rust build failed, the App's page does
 * not compile, the runner stops, or `READY_WAIT` passes.
 */
const until = Effect.fn('DevClient.until')(function* (
	done: (status: Status) => boolean,
	notYet: string,
) {
	const { data } = yield* Runner
	const found = yield* statuses.pipe(
		Stream.mapEffect((status) =>
			status.buildFailed
				? Effect.fail(
						new DevError({
							message: `${status.buildFailed} did not build. See ${devLogPath(data)}`,
						}),
					)
				: status.pageError
					? Effect.fail(new DevError({ message: status.pageError }))
					: Effect.succeed(status),
		),
		Stream.filter(done),
		Stream.runHead,
		Effect.timeoutOrElse({
			duration: READY_WAIT,
			orElse: () => Effect.fail(new StillStarting({ message: notYet })),
		}),
	)
	return yield* Effect.fromOption(found).pipe(Effect.mapError(() => stopped(data)))
})

/** Waits until the runner's first start is done: until then it would replace any data put in. */
const untilStarted = until((status) => !status.starting, 'The stack is still starting.')

/**
 * Waits until everything meant to run answers. With `duringStart`, also while the runner's first
 * start is still going, which is how its own first fixture waits.
 */
export const untilReady = (duringStart = false) =>
	until(
		(status) => status.ready && (duringStart || !status.starting),
		'The stack is not ready yet.',
	)

/**
 * Keeps one of the runner's held streams open until the scope closes, once it has said `ready`.
 * The runner lets go when the connection does, however this process ends.
 */
const keep = Effect.fn('DevClient.keep')(function* <A>(
	stream: Stream.Stream<A, DevError>,
	ready: A,
	other: (value: A) => Effect.Effect<void>,
) {
	const { data } = yield* Runner
	const held = yield* Deferred.make<void, DevError>()
	yield* stream.pipe(
		Stream.runForEach((value) =>
			value === ready ? Deferred.succeed(held, undefined) : other(value),
		),
		Effect.onExit((exit) =>
			Exit.isFailure(exit)
				? Deferred.failCause(held, exit.cause)
				: Deferred.fail(held, stopped(data)),
		),
		Effect.forkScoped,
	)
	yield* Deferred.await(held)
})

/** Holds the fixture turn until the scope closes, saying so when another apply has it first. */
const takeTurn = Runner.use(({ data, rpc }) =>
	keep(rpc.Turn().pipe(Stream.mapError(() => stopped(data))), 'granted', () =>
		Console.log('[dev-runner] Another fixture is being applied. This one waits for it.'),
	),
)

/** Holds a runner started `--held` until the scope closes. */
const hold = Runner.use(({ data, rpc }) =>
	keep(rpc.Hold().pipe(Stream.mapError(() => stopped(data))), 'held', () => Effect.void),
)

/**
 * The runner as a fixture's helpers use it, from code that is not Effect yet: the latest status
 * it pushed, read at once, and its commands as promises. `close` disconnects, which ends every
 * hold and turn this connection had.
 */
export async function connectRunner(paths: {
	readonly data: string
	readonly primary: string
	readonly worktree: string
}) {
	const runtime = ManagedRuntime.make(Runner.layer(paths.data))
	let latest: Status | undefined
	let gone: DevError | undefined
	const call = <A, E>(effect: Effect.Effect<A, E, Runner>) => runtime.runPromise(effect)
	/** Runs `effect` in a scope that stays open until the returned function closes it. */
	const held = async <E>(effect: Effect.Effect<void, E, Runner | Scope.Scope>) => {
		const scope = await runtime.runPromise(Scope.make())
		await call(effect.pipe(Effect.provideService(Scope.Scope, scope)))
		return () => call(Scope.close(scope, Exit.void))
	}
	try {
		await call(
			Effect.gen(function* () {
				const first = yield* Deferred.make<void, DevError>()
				yield* statuses.pipe(
					Stream.runForEach((status) =>
						Effect.sync(() => (latest = status)).pipe(
							Effect.andThen(Deferred.succeed(first, undefined)),
						),
					),
					Effect.catch((error) => Effect.sync(() => (gone = error))),
					Effect.ensuring(
						Effect.suspend(() => {
							gone ??= stopped(paths.data)
							return Deferred.fail(first, latest ? gone : new DevError({ message: NOT_RUNNING }))
						}),
					),
					Effect.forkDetach,
				)
				yield* Deferred.await(first)
			}),
		)
	} catch (error) {
		await runtime.dispose()
		throw error
	}
	return {
		...paths,
		/** The status the runner pushed last. Throws once the runner can no longer be used. */
		runtime: (): Status => {
			if (gone) throw gone
			if (latest?.buildFailed) {
				throw new DevError({
					message: `${latest.buildFailed} did not build. See ${devLogPath(paths.data)}`,
				})
			}
			return latest!
		},
		/** The status now, asked afresh rather than as last pushed. */
		current: () => call(current),
		untilStarted: () => call(untilStarted),
		untilReady: (duringStart = false) => call(untilReady(duringStart)),
		/** Waits for the fixture turn and holds it until the returned function is called. */
		turn: () => held(takeTurn),
		/** For a runner started `--held`: holds it until this connection closes. */
		hold: () => held(hold),
		halt: () => call(Runner.use(({ rpc }) => rpc.Halt())),
		startStack: () => call(Runner.use(({ rpc }) => rpc.StartStack())),
		applied: () => call(Runner.use(({ rpc }) => rpc.Applied())),
		restart: (name: string): Promise<ProgramState> =>
			call(Runner.use(({ rpc }) => rpc.Restart({ name }))),
		stop: (name: string): Promise<ProgramState> =>
			call(Runner.use(({ rpc }) => rpc.Stop({ name }))),
		close: () => runtime.dispose(),
	}
}

export type ConnectedRunner = Awaited<ReturnType<typeof connectRunner>>
