import type { ContentType } from '@amberite/contracts/engine'
import { type ProjectV3, ServerContent } from '@amberite/contracts/modrinth'
import { type EngineClient, Where } from '@amberite/client-runtime/instances'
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

/** `ServerInstalled`: the server project's new instance is ready to play. */
export const ServerInstallOutcome = UiSchema.TaggedEnum({
	ServerInstalled: {
		projectId: Schema.String,
		instanceId: Schema.String,
		name: Schema.String,
	},
	InstallFailed: { projectId: Schema.String, reason: Schema.String },
})
export type ServerInstallOutcome = typeof ServerInstallOutcome.Type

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
 * Starts making an instance of this machine from a modpack version. Unless `duplicate`, a pack
 * this machine already has is answered as `found` and nothing starts; otherwise as the new
 * instance's id.
 */
export const startModpackInstance = Effect.fn('startModpackInstance')(function* (
	engine: EngineClient,
	pack: Omit<typeof AlreadyInstalled.Type, 'instanceId' | 'name'>,
	duplicate: boolean,
) {
	if (!duplicate) {
		const instances = yield* Stream.runHead(engine.WatchInstances())
		const existing = Option.getOrElse(instances, () => []).find(
			({ link }) => link?._tag === 'ModrinthModpack' && link.projectId === pack.projectId,
		)
		if (existing !== undefined)
			return { found: { ...pack, instanceId: existing.id, name: existing.name } }
	}
	const instanceId = `local:${uuidV4Unsafe()}`
	yield* engine.CreateModpackInstanceDiscard({
		instanceId,
		location: { _tag: 'FromVersionId', ...pack },
		link: null,
	})
	return { instanceId }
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
						startModpackInstance(engine, pack, duplicate),
					).pipe(
						Effect.map((started) =>
							'found' in started
								? ModpackOutcome.AlreadyInstalled(started.found)
								: ModpackOutcome.Installed({ projectId: pack.projectId }),
						),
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

/** What installing a Java server project needs. */
export const ServerInstall = Schema.Struct({
	projectId: Schema.String,
	name: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	address: Schema.String,
	content: ServerContent,
})
export type ServerInstall = typeof ServerInstall.Type

/** The install of a Java server project, `null` for any other project. */
export const serverInstallOf = (project: ProjectV3): ServerInstall | null => {
	const server = project.minecraftJavaServer
	return server === undefined || server === null
		? null
		: {
				projectId: project.id,
				name: project.name,
				iconUrl: project.iconUrl ?? null,
				address: server.address,
				content: server.content,
			}
}

/**
 * Installs a server project as the old App did: a new instance of its modpack, or of the Minecraft
 * it recommends, linked to it, with the server in its list once the install finishes.
 */
export class InstallServerProject extends Command.Service<InstallServerProject>()(
	'content/InstallServerProject',
	{
		args: ServerInstall.fields,
		success: ServerInstallOutcome,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ projectId, name, iconUrl, address, content }) =>
					onEngine({ _tag: 'Local' }, (engine) =>
						Effect.gen(function* () {
							const instanceId = `local:${uuidV4Unsafe()}`
							if (content.kind === 'modpack') {
								yield* engine.CreateModpackInstance({
									instanceId,
									location: {
										_tag: 'FromVersionId',
										projectId: content.projectId,
										versionId: content.versionId,
										title: name,
										iconUrl,
									},
									link: {
										_tag: 'ServerProjectModpack',
										serverProjectId: projectId,
										contentProjectId: content.projectId,
										contentVersionId: content.versionId,
									},
								})
							} else {
								const gameVersion =
									content.recommendedGameVersion ?? content.supportedGameVersions[0]
								if (gameVersion === undefined)
									return ServerInstallOutcome.InstallFailed({
										projectId,
										reason: 'The server names no Minecraft version to play it on.',
									})
								yield* engine.CreateInstance({
									instanceId,
									name,
									gameVersion,
									loader: 'vanilla',
									loaderVersion: null,
									iconPath: iconUrl,
									iconConfig: null,
									link: { _tag: 'ServerProject', projectId },
								})
							}
							yield* engine.EnsureManagedInstanceServer({ instanceId, name, address })
							return ServerInstallOutcome.ServerInstalled({ projectId, instanceId, name })
						}),
					).pipe(
						Effect.catchCause((cause) =>
							Effect.succeed(
								ServerInstallOutcome.InstallFailed({ projectId, reason: causeMessage(cause) }),
							),
						),
						Effect.provideContext(context),
					),
		),
	)
}
