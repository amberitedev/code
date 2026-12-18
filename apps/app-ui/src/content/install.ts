import type { ContentType } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'

import { engines, onEngine } from './engineCall.ts'

/** What starting an install ends with: the project's id, and why it failed. */
export const InstallOutcome = UiSchema.TaggedEnum({
	Installed: { projectId: Schema.String },
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
})

const LOADERS = new Set(['fabric', 'forge', 'neoforge', 'quilt'])

/** Maps a Modrinth project type to the engine's: Modrinth says `shader` and so does the engine. */
export const contentType = (projectType: string): ContentType =>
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
						Effect.match({
							onSuccess: () => InstallOutcome.Installed({ projectId }),
							onFailure: (error) =>
								InstallOutcome.InstallFailed({ projectId, reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Starts making a new instance from a modpack version, which the download manager follows. The
 * instance is this machine's.
 */
export class InstallModpack extends Command.Service<InstallModpack>()('content/InstallModpack', {
	args: {
		projectId: Schema.String,
		versionId: Schema.String,
		title: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
	},
	success: InstallOutcome,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ projectId, versionId, title, iconUrl }) =>
					onEngine({ _tag: 'Local' }, (engine) =>
						engine.CreateModpackInstanceDiscard({
							instanceId: `local:${uuidV4Unsafe()}`,
							location: { _tag: 'FromVersionId', projectId, versionId, title, iconUrl },
						}),
					).pipe(
						Effect.match({
							onSuccess: () => InstallOutcome.Installed({ projectId }),
							onFailure: (error) =>
								InstallOutcome.InstallFailed({ projectId, reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}
