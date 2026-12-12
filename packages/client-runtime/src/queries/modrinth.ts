import { Project, ProjectNotFound } from '@amberite/contracts/modrinth'
import { Effect, Schema } from 'effect'
import { HttpClientError } from 'effect/http'
import { Query } from 'effect/ui'

import { Modrinth } from '../modrinth.ts'

/** A Modrinth project by id or slug. */
export class GetProject extends Query.Service<GetProject>()('modrinth/GetProject', {
	args: { id: Schema.String },
	success: Project,
	error: Schema.Union([
		ProjectNotFound,
		Schema.instanceOf(HttpClientError.HttpClientError),
		Schema.instanceOf(Schema.SchemaError),
	]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.getProject(id),
		),
	)
}
