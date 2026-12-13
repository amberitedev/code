/** Running games. `WatchProcessEvents` reports starts and exits. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { EngineError } from './shared'

export const Process = Schema.Struct({
	processId: Schema.String,
	instanceId: Schema.String,
	instancePath: Schema.String,
	instanceName: Schema.String,
	startTime: Schema.DateTimeUtc,
})
export type Process = typeof Process.Type

export const ProcessRpcs = RpcGroup.make(
	/** The running games of every instance the caller may view. */
	Rpc.make('ListProcesses', { success: Schema.Array(Process), error: EngineError }),
	Rpc.make('ListInstanceProcesses', {
		payload: { instanceId: Schema.String },
		success: Schema.Array(Process),
		error: EngineError,
	}),
	/** A game that already exited is not an error. */
	Rpc.make('KillProcess', { payload: { processId: Schema.String }, error: EngineError }),
)
