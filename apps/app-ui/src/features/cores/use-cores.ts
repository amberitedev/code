import type { ListedCore } from '@amberite/contracts/backend'
import { ApiCallError } from '@amberite/client-runtime/contract'
import { Cores } from '@amberite/client-runtime/cores'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { Effect } from 'effect'
import { Query } from 'effect/ui'

/** The account's Cores. Listing them also starts connecting to each. */
export class ListCores extends Query.Service<ListCores>()('cores/ListCores', {
	success: wire<ReadonlyArray<ListedCore>>(),
	error: ApiCallError,
	staleTime: '30 seconds',
}) {
	static readonly layer = this.toLayer(Effect.map(Cores, (cores) => () => retryQuery()(cores.list)))
}
