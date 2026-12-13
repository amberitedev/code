/** An instance's game logs, saved and live. Output has the user's name and tokens censored. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError, Num, Remote } from './shared'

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

export const LogRpcs = RpcGroup.make(
	/** The instance's log files and crash reports, newest first. */
	Rpc.make('ListInstanceLogs', {
		payload: {
			instanceId: Schema.String,
			/** Leaves out each log's output. */
			withoutOutput: Schema.optionalKey(Schema.Boolean),
		},
		success: Schema.Array(Log),
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('GetInstanceLogOutput', {
		payload: LogFile,
		success: Schema.String,
		error: EngineError,
	}).annotate(Remote, true),
	Rpc.make('DeleteInstanceLog', { payload: LogFile, error: EngineError }).annotate(Remote, true),
	Rpc.make('WatchLiveLog', {
		payload: { instanceId: Schema.String },
		success: LiveLog,
		error: EngineError,
		stream: true,
	}),
	Rpc.make('ClearLiveLog', { payload: { instanceId: Schema.String }, error: EngineError }),
)
