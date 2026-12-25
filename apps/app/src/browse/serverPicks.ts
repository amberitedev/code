import type { EngineClient } from '@amberite/client-runtime/instances'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { ReleaseChannel } from '@amberite/contracts/engine'
import { versionMatchesCompatibilityTarget } from '@amberite/ui/utils/version-compatibility'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import { Command, Query, UiSchema } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { contentType } from '../content/install.ts'
import { outlivePage } from '../outlivePage.ts'
import type { SetupFrom } from '../routes.ts'
import { newestFor } from './ChooseVersionModal.ts'

const AtServer = { coreId: Schema.String, serverId: Schema.String }
type AtServer = { readonly coreId: string; readonly serverId: string }

/** The server a page collects picks for, which is one that is set up. */
export const collectingFor = ({
	instanceId,
	coreId,
	from,
}: {
	readonly instanceId?: string | undefined
	readonly coreId?: string | undefined
	readonly from?: SetupFrom | undefined
}): AtServer | undefined =>
	coreId === undefined || instanceId === undefined || from !== undefined
		? undefined
		: { coreId, serverId: instanceId }

/** A project picked for a server and not installed yet. */
const ServerPick = Schema.Struct({
	projectId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	versionId: Schema.String,
	/** The version does not fit the server, so it goes in as it is, without its dependencies. */
	alone: Schema.Boolean,
	/** The projects its version requires, which are installed with it. */
	needs: Schema.Array(Schema.String),
})
export type ServerPick = typeof ServerPick.Type

const Stored = Schema.fromJsonString(Schema.Array(ServerPick))
const decode = Schema.decodeOption(Stored)
const encode = Schema.encodeSync(Stored)

const keyOf = ({ coreId, serverId }: AtServer) => `server-install-queue:${coreId}:${serverId}`

/** Picks outlive the page they were made on, as each tab and project is a page of its own. */
const read = (at: AtServer): ReadonlyArray<ServerPick> => {
	try {
		return Option.getOrElse(decode(globalThis.localStorage.getItem(keyOf(at)) ?? '[]'), () => [])
	} catch {
		return []
	}
}

const write = (at: AtServer, picks: ReadonlyArray<ServerPick>) =>
	Effect.sync(() => {
		try {
			if (picks.length === 0) globalThis.localStorage.removeItem(keyOf(at))
			else globalThis.localStorage.setItem(keyOf(at), encode(picks))
		} catch {
			// Storage is full or off, so nothing can be kept.
		}
	})

/** Every project a server gets when its picks are installed. */
export const pickedIds = (picks: ReadonlyArray<ServerPick>) =>
	new Set(picks.flatMap(({ projectId, needs }) => [projectId, ...needs]))

export class ServerPicks extends Query.Service<ServerPicks>()('browse/ServerPicks', {
	args: AtServer,
	success: Schema.Array(ServerPick),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(Effect.succeed((at) => Effect.sync(() => read(at))))
}

const PickOutcome = UiSchema.TaggedEnum({
	PickedForServer: { projectId: Schema.String },
	NotPicked: { projectId: Schema.String, title: Schema.String, reason: Schema.String },
})

/** Picks a project: the version asked for, or the newest one that fits the server. */
export class PickForServer extends Command.Service<PickForServer>()('browse/PickForServer', {
	args: {
		...AtServer,
		project: Schema.Struct({
			projectId: Schema.String,
			title: Schema.String,
			iconUrl: Schema.NullOr(Schema.String),
			projectType: Schema.String,
		}),
		/** What the server runs. */
		target: Schema.Struct({
			gameVersion: Schema.String,
			loader: Schema.String,
			channel: ReleaseChannel,
		}),
		versionId: Schema.NullOr(Schema.String),
	},
	success: PickOutcome,
	invalidates: ({ coreId, serverId }) => [ServerPicks.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ coreId, serverId, project, target, versionId }) =>
					Effect.gen(function* () {
						const { projectId, title, projectType } = project
						const versions = yield* modrinth.api.projects.getProjectVersions({
							params: { id: projectId },
							query: {},
						})
						const fitting = versions
							.toSorted((a, b) => DateTime.Order(b.datePublished, a.datePublished))
							.filter(({ gameVersions, loaders }) =>
								versionMatchesCompatibilityTarget(
									{ game_versions: gameVersions, loaders },
									{ ...target, projectType },
								),
							)
						const version =
							versionId === null
								? newestFor(fitting, target.channel)
								: versions.find(({ id }) => id === versionId)
						if (version === undefined)
							return PickOutcome.NotPicked({
								projectId,
								title,
								reason: 'No compatible server version is available for this project.',
							})
						const pick: ServerPick = {
							...project,
							versionId: version.id,
							alone: !fitting.includes(version),
							needs: version.dependencies.flatMap(({ dependencyType, projectId }) =>
								dependencyType === 'required' && projectId ? [projectId] : [],
							),
						}
						const at = { coreId, serverId }
						yield* write(at, [...read(at).filter((each) => each.projectId !== projectId), pick])
						return PickOutcome.PickedForServer({ projectId })
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.succeed(
								PickOutcome.NotPicked({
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

/** Lets go of one pick, or of all of them. */
export class Unpick extends Command.Service<Unpick>()('browse/Unpick', {
	args: { ...AtServer, projectId: Schema.NullOr(Schema.String) },
	invalidates: ({ coreId, serverId }) => [ServerPicks.entry({ coreId, serverId })],
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ projectId, ...at }) =>
			write(at, projectId === null ? [] : read(at).filter((each) => each.projectId !== projectId)),
		),
	)
}

const InstallPicksOutcome = UiSchema.TaggedEnum({
	InstalledPicks: {},
	/** What went in with all it needs is no longer picked; the rest still is. */
	PicksFailed: { title: Schema.String, reason: Schema.String },
})

// An install outlives its page, so one started from the next page waits for it.
const installing = Semaphore.makeUnsafe(1)

/** Installs a server's picks one by one, as a Core takes one project at a time. */
export class InstallPicks extends Command.Service<InstallPicks>()('browse/InstallPicks', {
	args: AtServer,
	success: InstallPicksOutcome,
	invalidates: (at) => [ServerPicks.entry(at)],
}) {
	static readonly layer = this.toLayer(
		Effect.map(engines, (context) => (at) => {
			const where = { _tag: 'Core', coreId: at.coreId, name: at.coreId } as const
			const install = <A, E, R>(
				{ title }: ServerPick,
				call: (engine: EngineClient) => Effect.Effect<A, E, R>,
			) =>
				onEngine(where, call).pipe(
					Effect.catchCause((cause) =>
						Effect.fail(InstallPicksOutcome.PicksFailed({ title, reason: causeMessage(cause) })),
					),
				)
			return Effect.gen(function* () {
				const picks = read(at)
				// All of them first, as what one of them needs leaves out what the server has: a project
				// picked at one version never comes in at another as well.
				for (const pick of picks)
					yield* install(pick, (engine) =>
						engine.AddProjectFromVersion({
							instanceId: at.serverId,
							versionId: pick.versionId,
							reason: 'standalone',
							dependentOnVersionId: null,
						}),
					)
				for (const pick of picks) {
					const { projectId, versionId, projectType } = pick
					if (!pick.alone)
						yield* install(pick, (engine) =>
							engine.InstallProjectWithDependencies({
								instanceId: at.serverId,
								projectId,
								versionId,
								contentType: contentType(projectType),
							}),
						)
					yield* write(
						at,
						read(at).filter((each) => each.projectId !== projectId),
					)
				}
				return InstallPicksOutcome.InstalledPicks()
			}).pipe(
				Effect.catch(Effect.succeed),
				installing.withPermit,
				Effect.provideContext(context),
				outlivePage,
			)
		}),
	)
}

export const ServerPicksLayer = Layer.mergeAll(
	ServerPicks.layer,
	PickForServer.layer,
	Unpick.layer,
	InstallPicks.layer,
)
