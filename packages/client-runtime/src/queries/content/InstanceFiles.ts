import { FileNotFound, InstanceFileItem, InvalidPath } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Query } from 'effect/ui'

import { Cores } from '../../core.ts'
import { Engine } from '../../engine.ts'
import { engineAt, Where } from '../../instances.ts'
import { ContentReadError } from './InstanceContent.ts'

/** The tag of every folder listing, which a write to an instance's files invalidates. */
export const InstanceFilesTag = Query.Tag('content/instance-files')

/**
 * A folder of an instance, `""` for its own. The engine has no watch for files, so whatever
 * writes to them invalidates `InstanceFilesTag`.
 */
export class InstanceFiles extends Query.Service<InstanceFiles>()('content/InstanceFiles', {
	args: { where: Where, instanceId: Schema.String, path: Schema.String },
	success: Schema.Array(InstanceFileItem),
	error: Schema.Union([...ContentReadError.members, InvalidPath, FileNotFound]),
	staleTime: '10 seconds',
	tags: [InstanceFilesTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId, path }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) =>
							engine.ListInstanceFiles({ instanceId, path }),
						),
					).pipe(Effect.provideContext(context)),
		),
	)
}
