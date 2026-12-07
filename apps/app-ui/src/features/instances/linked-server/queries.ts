import { type LinkedServer, sharing } from '@amberite/contracts/backend'
import { Backend } from '@amberite/client-runtime/backend'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { get_instance_worlds, type World } from '../../../helpers/worlds.ts'

/** The server a Play instance joins through its share, for one account. */
export class GetLinkedServer extends Query.Service<GetLinkedServer>()(
	'instances/hosting/GetLinkedServer',
	{
		args: {
			instanceId: Schema.String,
			sharedInstanceId: Schema.String,
			userId: Schema.NullOr(Schema.String),
		},
		success: wire<{
			readonly instanceId: string
			readonly sharedId: string
			readonly userId: string | null
			readonly linkedServer: LinkedServer | null
		}>(),
		error: ApiCallError,
		// Not polled: launching reads it again (`refreshOnlineStatus`) and joins that address.
		staleTime: '30 seconds',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ instanceId, sharedInstanceId, userId }) =>
					// The old client asked with `query_linked_server`; the backend always answers it.
					Effect.map(
						backend.call(sharing.GetSharedInstance, { params: { id: sharedInstanceId } }),
						(shared) => ({
							instanceId,
							sharedId: sharedInstanceId,
							userId,
							linkedServer: shared.linked_server,
						}),
					),
		),
	)
}

/** The instance's worlds as listed, to find the server a Play instance joins before it loads. */
export class LinkedServerWorlds extends Query.Service<LinkedServerWorlds>()(
	'instances/hosting/LinkedServerWorlds',
	{
		args: { instanceId: Schema.String },
		success: wire<ReadonlyArray<World>>(),
		error: ApiCallError,
		staleTime: 0,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(Effect.provideService(get_instance_worlds(instanceId), Local, local)),
		),
	)
}
