import { Modrinth } from '@amberite/client-runtime/modrinth'
import { ReleaseChannel } from '@amberite/contracts/engine'
import type { Version, VersionV3 } from '@amberite/contracts/modrinth'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { NotificationChange } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'

import { ENVIRONMENTS } from '../browse/BrowseFilters.ts'
import { matchesFilters, newestFor } from '../browse/ChooseVersionModal.ts'
import { causeMessage } from '../causeMessage.ts'
import { serverLoaders } from '../playing/newInstance.ts'
import { PickedProject } from '../shell/new-instance.ts'

const PLUGIN_LOADERS = ['paper', 'purpur', 'spigot', 'bukkit']

/** The loaders of a server that the project runs on. A data pack needs none. */
export const serverLoadersFor = (projectType: string, loaders: ReadonlyArray<string>) =>
	serverLoaders.filter((loader) =>
		projectType === 'datapack'
			? loader === 'vanilla' && loaders.includes('datapack')
			: loaders.includes(loader) ||
				(loader === 'paper' && PLUGIN_LOADERS.some((each) => loaders.includes(each))),
	)

/** What the filters ask of the version; an empty list asks nothing. */
const Wanted = Schema.Struct({
	gameVersions: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
})

/** The version of a mod, plugin or data pack that a new server gets: the newest that runs on one. */
export const serverVersionOf = (
	projectType: string,
	versions: ReadonlyArray<Version>,
	extras: ReadonlyArray<Pick<typeof VersionV3.Type, 'id' | 'minecraftMod'>>,
	channel: ReleaseChannel,
	wanted: typeof Wanted.Type = { gameVersions: [], loaders: [] },
) =>
	newestFor(
		versions
			.toSorted((a, b) => DateTime.Order(b.datePublished, a.datePublished))
			.filter((version) => {
				const environment = extras.find(({ id }) => id === version.id)?.minecraftMod?.environment
				return (
					(environment == null || ENVIRONMENTS.anyServer.includes(environment)) &&
					serverLoadersFor(projectType, version.loaders).length > 0 &&
					version.gameVersions.length > 0 &&
					matchesFilters(version, wanted)
				)
			}),
		channel,
	)

const messages = defineMessages({
	failed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
})

/** Says why a project cannot go on a server. */
export const couldNotSetUp = (
	{ formatMessage }: VIntl,
	{ title, reason }: { readonly title: string; readonly reason: string },
) =>
	NotificationChange.Added({
		notification: {
			title: formatMessage(messages.failed, { project: title }),
			text: reason,
			type: 'error',
		},
	})

const PrepareOutcome = UiSchema.TaggedEnum({
	Prepared: { project: PickedProject },
	NotPrepared: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
})

/**
 * Settles which version of a project a server is set up with, so that its setup offers only what
 * that version runs on. A `versionId` it already has is kept.
 */
export class PrepareServerProject extends Command.Service<PrepareServerProject>()(
	'creation/PrepareServerProject',
	{
		args: { project: PickedProject, channel: ReleaseChannel, wanted: Schema.optional(Wanted) },
		success: PrepareOutcome,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ project, channel, wanted }) =>
					Effect.gen(function* () {
						const { projectId, versionId, projectType, title } = project
						const versions =
							versionId === null
								? yield* modrinth.api.projects.getProjectVersions({
										params: { id: projectId },
										query: {},
									})
								: [yield* modrinth.getVersion(versionId)]
						const extras =
							versions.length === 0
								? []
								: yield* modrinth.api.versionsV3.getVersions({
										query: { ids: versions.map(({ id }) => id) },
									})
						const version = serverVersionOf(projectType, versions, extras, channel, wanted)
						return version === undefined
							? PrepareOutcome.NotPrepared({
									projectId,
									title,
									reason: 'No compatible server version is available for this project.',
								})
							: PrepareOutcome.Prepared({
									project: {
										...project,
										versionId: version.id,
										loaders: serverLoadersFor(projectType, version.loaders),
										gameVersions: version.gameVersions,
									},
								})
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.succeed(
								PrepareOutcome.NotPrepared({
									projectId: project.projectId,
									title: project.title,
									reason: causeMessage(cause),
								}),
							),
						),
					),
		),
	)
}
