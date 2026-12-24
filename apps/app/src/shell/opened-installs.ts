import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { Picking, pickingOf } from '../browse/InstallToInstanceModal.ts'
import { enableSandbox } from '../playing/sandbox.ts'

/** What an install link offers: a modpack to make an instance of, or a project to pick one for. */
export const OpenedInstall = Schema.TaggedUnion({
	Modpack: {
		projectId: Schema.String,
		versionId: Schema.String,
		title: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
	},
	Project: { picking: Picking },
})
export type OpenedInstall = typeof OpenedInstall.Type

/**
 * Looks up what an install link names, a project or one of its versions. A modpack link without a
 * version offers the newest.
 */
export class FindOpenedInstall extends Command.Service<FindOpenedInstall>()(
	'shell/FindOpenedInstall',
	{
		args: { projectId: Schema.NullOr(Schema.String), versionId: Schema.NullOr(Schema.String) },
		success: OpenedInstall,
		error: Schema.String,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ projectId, versionId }) =>
					Effect.gen(function* () {
						const id =
							projectId ??
							(versionId === null ? '' : (yield* modrinth.getVersion(versionId)).projectId)
						const project = yield* modrinth.getProject(id)
						if (project.projectType !== 'modpack')
							return OpenedInstall.cases.Project.make({ picking: pickingOf(project, versionId) })
						const latest =
							versionId ??
							(yield* modrinth.api.projects.getProjectVersions({ params: { id }, query: {} }))[0]
								?.id
						if (latest === undefined) return yield* Effect.fail(`${project.title} has no versions`)
						return OpenedInstall.cases.Modpack.make({
							projectId: id,
							versionId: latest,
							title: project.title,
							iconUrl: project.iconUrl ?? null,
						})
					}).pipe(Effect.mapError((error) => (typeof error === 'string' ? error : error.message))),
		),
	)
}

/**
 * Starts a new instance from an opened `.mrpack` file, which the download manager follows. With
 * `sandbox` it turns the sandbox on for the new instance once it exists.
 */
export class InstallModpackFile extends Command.Service<InstallModpackFile>()(
	'shell/InstallModpackFile',
	{ args: { path: Schema.String, sandbox: Schema.Boolean }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ path, sandbox }) => {
			const instanceId = `local:${uuidV4Unsafe()}`
			const started = engine.CreateModpackInstanceDiscard({
				instanceId,
				location: { _tag: 'FromFile', path },
				link: null,
			})
			return (sandbox ? Effect.andThen(started, enableSandbox(engine, instanceId)) : started).pipe(
				Effect.mapError((error) => error.message),
			)
		}),
	)
}
