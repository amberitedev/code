import * as Layer from 'effect/Layer'
import type { KeyValueStore } from 'effect/persistence'
import { Query, QueryPersistence } from 'effect/ui'

/**
 * The Query cache of the account `userId`, whose `persist` queries are saved under its id, as
 * `QueryPersistence` asks. Signed out (null), nothing is saved. Provide it keyed on the user id,
 * so another account starts with a fresh cache.
 */
export const layer = (
	userId: string | null,
): Layer.Layer<Query.Cache, never, KeyValueStore.KeyValueStore> =>
	userId === null
		? Query.layer()
		: Query.layer().pipe(
				Layer.provide(
					QueryPersistence.layerKvs({ prefix: `amberite/${userId}`, maxAge: '30 days' }),
				),
			)
