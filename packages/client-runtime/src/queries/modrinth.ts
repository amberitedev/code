import type { Labrinth } from '@modrinth/api-client/effect'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { Modrinth, ModrinthError } from '../modrinth.ts'

// Modrinth's answers are typed by upstream's client and not checked again here.
const Project = Schema.declare(
	(input: unknown): input is Labrinth.Projects.v3.Project =>
		typeof input === 'object' && input !== null,
)

/** A Modrinth project by id or slug. */
export class GetProject extends Query.Service<GetProject>()('modrinth/GetProject', {
	args: { id: Schema.String },
	success: Project,
	error: Schema.instanceOf(ModrinthError),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.call((client) => client.labrinth.projects_v3.get(id)),
		),
	)
}
