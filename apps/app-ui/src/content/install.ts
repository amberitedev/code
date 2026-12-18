import type { ContentType } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, UiSchema } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from './engineCall.ts'

/** What starting an install ends with: the project's id, and why it failed. */
const InstallOutcome = UiSchema.TaggedEnum({
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
})

const LOADERS = new Set(['fabric', 'forge', 'neoforge', 'quilt'])

/** Maps a Modrinth project type to the engine's: Modrinth says `shader` and so does the engine. */
const contentType = (projectType: string): ContentType =>
	(['mod', 'plugin', 'datapack', 'resourcepack', 'shader', 'modpack'] as const).find(
		(type) => type === projectType,
	) ?? 'mod'

/** The loaders among a search hit's or project's categories. */
export const loadersOf = (categories: ReadonlyArray<string>) =>
	categories.filter((category) => LOADERS.has(category))

/**
 * Installs a project into an instance, with the dependencies its version needs. `versionId` null
 * picks the newest version that fits the instance.
 */
export class InstallProject extends Command.Service<InstallProject>()('content/InstallProject', {
	args: {
		where: Where,
		instanceId: Schema.String,
		projectId: Schema.String,
		versionId: Schema.NullOr(Schema.String),
		projectType: Schema.String,
	},
	success: InstallOutcome,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, projectId, versionId, projectType }) =>
					onEngine(where, (engine) =>
						engine.InstallProjectWithDependencies({
							instanceId,
							projectId,
							versionId,
							contentType: contentType(projectType),
						}),
					).pipe(
						Effect.matchCause({
							onSuccess: () => InstallOutcome.Installed({ projectId }),
							onFailure: (cause) =>
								InstallOutcome.InstallFailed({ projectId, reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

const ModpackArgs = {
	projectId: Schema.String,
	versionId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
}

/** A modpack this machine has an instance of: the pack, to install anyway, and that instance. */
export const AlreadyInstalled = Schema.Struct({
	...ModpackArgs,
	instanceId: Schema.String,
	name: Schema.String,
})

const ModpackOutcome = UiSchema.TaggedEnum({
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
	AlreadyInstalled: AlreadyInstalled.fields,
})

/**
 * Starts making a new instance from a modpack version, which the download manager follows. The
 * instance is this machine's. Unless `duplicate`, a pack this machine already has ends as
 * `AlreadyInstalled`, for the page to ask first.
 */
export class InstallModpack extends Command.Service<InstallModpack>()('content/InstallModpack', {
	args: { ...ModpackArgs, duplicate: Schema.Boolean },
	success: ModpackOutcome,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ duplicate, ...pack }) =>
					onEngine({ _tag: 'Local' }, (engine) =>
						Effect.gen(function* () {
							if (!duplicate) {
								const instances = yield* Stream.runHead(engine.WatchInstances())
								const existing = Option.getOrElse(instances, () => []).find(
									({ link }) =>
										link?._tag === 'ModrinthModpack' && link.projectId === pack.projectId,
								)
								if (existing !== undefined)
									return ModpackOutcome.AlreadyInstalled({
										...pack,
										instanceId: existing.id,
										name: existing.name,
									})
							}
							yield* engine.CreateModpackInstanceDiscard({
								instanceId: `local:${uuidV4Unsafe()}`,
								location: { _tag: 'FromVersionId', ...pack },
							})
							return ModpackOutcome.Installed({ projectId: pack.projectId })
						}),
					).pipe(
						Effect.catchCause((cause) =>
							Effect.succeed(
								ModpackOutcome.InstallFailed({
									projectId: pack.projectId,
									reason: causeMessage(cause),
								}),
							),
						),
						Effect.provideContext(context),
					),
		),
	)
}
