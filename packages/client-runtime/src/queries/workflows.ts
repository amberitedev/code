import { Forbidden, SessionEnded, WorkflowRun } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

import { Engine } from '../engine.ts'

/** This App's installs that have not finished, whole, again after each change. */
export class Workflows extends Query.StreamService<Workflows>()('workflows/Workflows', {
	args: {},
	success: Schema.Array(WorkflowRun),
	error: Schema.Union([SessionEnded, Forbidden, RpcClientError.RpcClientError]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => () => engine.WatchWorkflows()),
	)
}
