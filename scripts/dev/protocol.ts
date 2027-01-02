// How commands reach a checkout's dev runner: Effect RPC over a local socket the runner listens
// on while it runs. Status is a stream the runner pushes, and a stream a client holds open (a
// hold, a fixture's turn) ends when its connection does, however the client went away.

import * as NodeCrypto from 'node:crypto'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'

import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

/**
 * `starting` until it answers (its port opens, or an App's rsfx dev server does). `stopped` was
 * asked for and stays that way until `rs <name>`. `failed` kept exiting or did not build, and
 * also waits for `rs <name>`.
 */
export const ProgramState = Schema.Literals(['starting', 'running', 'stopped', 'failed'])
export type ProgramState = typeof ProgramState.Type

const Ports = Schema.Struct({
	app: Schema.Number,
	backend: Schema.Number,
	/** The first Core's port. Any further Core takes a free one when it starts. */
	core: Schema.Number,
	/** The Effect UI devtools, which the frontend serves. */
	devtools: Schema.Number,
})

/** What the runner has started and where to reach it. `.data/runtime.json` holds the same. */
export const Status = Schema.Struct({
	pid: Schema.Number,
	branch: Schema.String,
	dataDir: Schema.String,
	/** A program whose Rust build failed. Whoever waits for the stack stops when it sees one. */
	buildFailed: Schema.optional(Schema.String),
	/**
	 * Until the runner has built the programs and started its first stack's programs, or applied
	 * its first fixture. Until then nothing else changes the stack's data.
	 */
	starting: Schema.Boolean,
	/** Everything meant to run answers, and the frontend serves the App's page. */
	ready: Schema.Boolean,
	/** The App's page does not compile: why, with the compiler's error. */
	pageError: Schema.optional(Schema.String),
	ports: Ports,
	/** Every program by label, such as `backend`, `core:1` and `app:2`. */
	programs: Schema.Record(Schema.String, ProgramState),
	/** The stack file's `id` the Apps and Cores below were started from. */
	stackId: Schema.optional(Schema.String),
	apps: Schema.Array(
		Schema.Struct({
			dataDir: Schema.String,
			index: Schema.Number,
			/** The account it signs in to, and its tab's host. */
			name: Schema.String,
			/** Opens this App in a plain browser tab, on its own origin. */
			tabUrl: Schema.String,
		}),
	),
	cores: Schema.Array(
		Schema.Struct({
			dataDir: Schema.String,
			index: Schema.Number,
			/** Where its API answers, over TLS with its own certificate. */
			url: Schema.String,
		}),
	),
	/** The `core-cli` program the Cores run, which the dev shell runs as its CLI. */
	coreCli: Schema.optional(Schema.String),
	/** Where the ports came from, such as `primary checkout`. */
	source: Schema.String,
	urls: Schema.Struct({ app: Schema.String, backend: Schema.String }),
})
export type Status = typeof Status.Type

export class UnknownProgram extends Schema.TaggedError<UnknownProgram>()('UnknownProgram', {
	program: Schema.String,
	known: Schema.Array(Schema.String),
}) {}

/** `app` found no App to start: none by that name, every App is up, or none could be added. */
export class NoApp extends Schema.TaggedError<NoApp>()('NoApp', { message: Schema.String }) {}

const Name = { name: Schema.String }

export const DevRunnerRpcs = RpcGroup.make(
	/** The status now, then again each time it changes. */
	Rpc.make('Watch', { success: Status, stream: true }),
	/** For a runner started `--held`: it stops once every hold has ended. */
	Rpc.make('Hold', { success: Schema.Literal('held'), stream: true }),
	/**
	 * A fixture's turn to replace the stack's data: `waiting` while another holds it, then
	 * `granted` until this stream ends.
	 */
	Rpc.make('Turn', { success: Schema.Literals(['waiting', 'granted']), stream: true }),
	/** Stops a program on purpose. Answers once it has exited, with its state. */
	Rpc.make('Stop', { payload: Name, success: ProgramState, error: UnknownProgram }),
	/**
	 * Starts a program again, building first when its Rust changed. Answers once it answers or
	 * has failed, with its state.
	 */
	Rpc.make('Restart', { payload: Name, success: ProgramState, error: UnknownProgram }),
	/** Starts an App with its window: the named one, the next that is down, or `+` a new one. */
	Rpc.make('App', {
		payload: { name: Schema.optional(Schema.String) },
		success: Schema.Struct({ label: Schema.String, state: ProgramState }),
		error: NoApp,
	}),
	/** Stops everything that holds data, so a fixture can replace it. */
	Rpc.make('Halt'),
	/** Starts the stack file a fixture just wrote, in place of the one that ran. */
	Rpc.make('StartStack'),
	/** A fixture is applied: stop what the mode leaves out. */
	Rpc.make('Applied'),
	/** Stops the runner and everything it started. */
	Rpc.make('Quit'),
)

/**
 * The runner's socket for a checkout's data folder: a named pipe on Windows, elsewhere a file in
 * the temporary folder, whose paths stay under the length a socket path allows.
 */
export function socketPath(data: string): string {
	const resolved = NodePath.resolve(data)
	const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
	const name = `amberite-dev-${NodeCrypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`
	return process.platform === 'win32'
		? `\\\\.\\pipe\\${name}`
		: NodePath.join(NodeOS.tmpdir(), `${name}.sock`)
}
