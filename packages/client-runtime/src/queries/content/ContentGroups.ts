import { ContentGroup } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import type { Cores } from '../../core.ts'
import type { Engine } from '../../engine.ts'
import { engineAt, feedKeys, Where } from '../../instances.ts'
import { ContentReadError } from './InstanceContent.ts'

/** The groups an instance's content is sorted into, in the order they are shown, live. */
export class ContentGroups extends Query.StreamService<ContentGroups>()('content/ContentGroups', {
	args: { where: Where, instanceId: Schema.String },
	success: Schema.Array(ContentGroup),
	error: ContentReadError,
	reactivityKeys: ({ where }) => feedKeys(where),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Stream.unwrap(
						Effect.map(engineAt(where), (engine) => engine.WatchContentGroups({ instanceId })),
					).pipe(Stream.provideContext(context)),
		),
	)
}
