import { instanceContent, type ProjectType } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

/** Every query under the old `['linkedModpackContent', ...]` key. */
export const LinkedContentTag = Query.Tag('linkedModpackContent')

/** How many of each kind of content the instance's modpack brought. */
export class LinkedModpackContentCounts extends Query.Service<LinkedModpackContentCounts>()(
	'instances/LinkedModpackContentCounts',
	{
		args: { instanceId: Schema.String },
		success: wire<{ readonly [K in ProjectType]?: number }>(),
		error: ApiCallError,
		staleTime: '30 seconds',
		tags: [LinkedContentTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(
						local.call(instanceContent.CountLinkedModpackContent, { params: { id: instanceId } }),
					),
		),
	)
}
