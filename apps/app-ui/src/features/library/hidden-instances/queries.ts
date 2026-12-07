import { library } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

/** Every query under the old `['hidden-instances', ...]` key. */
export const HiddenInstancesTag = Query.Tag('hidden-instances')

/**
 * The ids of the instances the account hid from the library, most recently hidden first. Keyed by
 * the account, so switching accounts reads its own list.
 */
export class ListHiddenInstances extends Query.Service<ListHiddenInstances>()(
	'library/ListHiddenInstances',
	{
		args: { userId: Schema.NullOr(Schema.String) },
		success: wire<ReadonlyArray<string>>(),
		error: ApiCallError,
		staleTime: 'Infinity',
		tags: [HiddenInstancesTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => retryQuery()(local.call(library.listHiddenInstances))),
	)
}
