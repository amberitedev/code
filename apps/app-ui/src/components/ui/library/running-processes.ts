import { type ProcessMetadata, processes } from '@amberite/contracts/engine'
import { followEvents } from '@amberite/client-runtime/follow'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'
import { Query } from 'effect/ui'

/**
 * The running processes, shared by Home and the title bar. Each process event reads the list
 * again, so it stays right for as long as anything watches it, and a Home visit reads it from
 * cache.
 */
export class RunningProcesses extends Query.StreamService<RunningProcesses>()(
	'processes/RunningProcesses',
	{
		success: wire<ReadonlyArray<ProcessMetadata>>(),
		error: ApiCallError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => {
			const fetch = retryQuery()(local.call(processes.ListProcesses))
			return followEvents(fetch, local.events.on('process'), () => fetch)
		}),
	)
}
