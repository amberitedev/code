import { Forbidden, SessionEnded, WorkflowRun } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

import { Cores } from '../core.ts'
import { Engine } from '../engine.ts'
import { engineAt, feedKeys, Where } from '../instances.ts'

/** The installs at `where` that have not finished, whole, again after each change. */
export class Workflows extends Query.StreamService<Workflows>()('workflows/Workflows', {
	args: { where: Where },
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Schema.Array(WorkflowRun),
	error: Schema.Union([SessionEnded, Forbidden, RpcClientError.RpcClientError]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where }) =>
					Stream.unwrap(Effect.map(engineAt(where), (engine) => engine.WatchWorkflows())).pipe(
						Stream.provideContext(context),
					),
		),
	)
}
