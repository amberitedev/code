import { Effect } from 'effect'
import { Command, Query } from 'effect/ui'

/**
 * On every query that reads the App, so a resync refetches them all, as `invalidateQueries()`
 * did. The cache has no "every query" target, so a query opts in with `tags: [AppQueriesTag]`.
 */
export const AppQueriesTag = Query.Tag('app')

/**
 * Refetches the App's queries. The socket sends a `resync` when it reopened or fell behind; its
 * first open lost nothing, so the App's start refetches nothing. The root runs it from
 * `Subscription.make('resync', useAppEvent('resync').pipe(Stream.map(() => Msg.Resynced())))`.
 * The old setup's `op_ended` dispatch is gone: platform/ops.ts `runOp` listens itself.
 */
export class ResyncAppQueries extends Command.Service<ResyncAppQueries>()('app/ResyncAppQueries', {
	invalidates: () => [AppQueriesTag],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}
