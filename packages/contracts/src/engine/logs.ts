/** An instance's game logs, saved and live. Output has the user's name and tokens censored. */
import * as Schema from 'effect/Schema'
import * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { Forbidden, InstanceNotFound, Num, Remote, SessionEnded } from './shared'

export const LogType = Schema.Literals(['infoLog', 'crashReport'])
export type LogType = typeof LogType.Type

export const Log = Schema.Struct({
	logType: LogType,
	filename: Schema.String,
	/** Seconds since the Unix epoch the file was last changed. */
	age: Num.u64,
	output: Schema.NullOr(Schema.String),
})
export type Log = typeof Log.Type

const LogFile = { instanceId: Schema.String, logType: LogType, filename: Schema.String }

/**
 * The running game's output: what it already wrote, then each line as it comes. `Buffered` replaces
 * what came before, so a watcher that fell behind gets it again.
 */
export const LiveLog = Schema.TaggedUnion({
	Buffered: { output: Schema.String },
	Log4j: {
		timestampMillis: Schema.NullOr(Num.i64),
		loggerName: Schema.NullOr(Schema.String),
		level: Schema.NullOr(Schema.String),
		threadName: Schema.NullOr(Schema.String),
		message: Schema.NullOr(Schema.String),
		throwable: Schema.NullOr(Schema.String),
	},
	Legacy: { message: Schema.String },
})
export type LiveLog = typeof LiveLog.Type

/** The name is not that of a log file: not one plain file name ending in `.log`, `.txt` or `.gz`. */
export class InvalidLogName extends Schema.TaggedError<InvalidLogName>()('InvalidLogName', {
	filename: Schema.String,
}) {
	override get message(): string {
		return `"${this.filename}" is not the name of a log.`
	}
}

export class LogNotFound extends Schema.TaggedError<LogNotFound>()('LogNotFound', {
	filename: Schema.String,
}) {
	override get message(): string {
		return `There is no log ${this.filename}.`
	}
}

/** Another program holds the log, usually the running game. It may pass once the game exits. */
export class LogInUse extends Schema.TaggedError<LogInUse>()('LogInUse', {
	filename: Schema.String,
}) {
	override get message(): string {
		return `${this.filename} is in use. Try again once the game has closed.`
	}
}

/** Every instance call can be refused by the host's access check. */
const access = [SessionEnded, Forbidden, InstanceNotFound] as const

/**
 * The instance's logs. Each call fails only with its own errors; anything else is a defect. Both
 * kinds do all of them.
 */
export const InstanceLogRpcs = RpcGroup.make(
	/** The instance's log files and crash reports, newest first. */
	Rpc.make('ListInstanceLogs', {
		payload: {
			instanceId: Schema.String,
			/** Leaves out each log's output. */
			withoutOutput: Schema.optionalKey(Schema.Boolean),
		},
		success: Schema.Array(Log),
		error: Schema.Union(access),
	}).annotate(Remote, true),
	Rpc.make('GetInstanceLogOutput', {
		payload: LogFile,
		success: Schema.String,
		error: Schema.Union([...access, InvalidLogName, LogNotFound]),
	}).annotate(Remote, true),
	Rpc.make('DeleteInstanceLog', {
		payload: LogFile,
		error: Schema.Union([...access, InvalidLogName, LogNotFound, LogInUse]),
	}).annotate(Remote, true),
	Rpc.make('WatchLiveLog', {
		payload: { instanceId: Schema.String },
		success: LiveLog,
		error: Schema.Union(access),
		stream: true,
	}),
	Rpc.make('ClearLiveLog', {
		payload: { instanceId: Schema.String },
		error: Schema.Union(access),
	}),
)
