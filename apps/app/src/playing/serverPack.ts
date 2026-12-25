import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { PackLocation } from '@amberite/contracts/engine'
import type { Dependency, Version } from '@amberite/contracts/modrinth'
import { ContentDiffItem } from '@amberite/ui/layouts/shared/installation-settings/types'
import { SecureRandom } from 'effect/crypto'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { outlivePage } from '../outlivePage.ts'
import { ActionFailed } from './commands.ts'
import { enableSandbox } from './sandbox.ts'

/** What a change to one project or file of a pack is, by the versions it moves between. */
interface PackChange {
	readonly type: 'added' | 'updated' | 'removed'
	readonly projectId?: string
	readonly fileName?: string
	readonly from?: string | null | undefined
	readonly to?: string | null | undefined
}

type Dependencies = ReadonlyArray<Dependency>

/** What moving from one version of a pack to another changes, by the two versions' dependencies. */
const packChanges = (
	current: Dependencies,
	latest: Dependencies,
): ReadonlyArray<PackChange> => {
	const projects = (all: Dependencies) =>
		new Map(all.flatMap((each) => (each.projectId ? [[each.projectId, each.versionId]] : [])))
	const files = (all: Dependencies) =>
		new Set(all.flatMap((each) => (!each.projectId && each.fileName ? [each.fileName] : [])))
	const [had, has] = [projects(current), projects(latest)]
	const [hadFiles, hasFiles] = [files(current), files(latest)]
	return [
		...[...has].flatMap(([projectId, to]): ReadonlyArray<PackChange> => {
			const from = had.get(projectId)
			if (!to || from === to) return []
			if (!had.has(projectId)) return [{ type: 'added', projectId, to }]
			return from ? [{ type: 'updated', projectId, from, to }] : []
		}),
		...[...had].flatMap(([projectId, from]): ReadonlyArray<PackChange> =>
			has.has(projectId) ? [] : [{ type: 'removed', projectId, from }],
		),
		...[...hasFiles]
			.filter((fileName) => !hadFiles.has(fileName))
			.map((fileName) => ({ type: 'added', fileName }) as const),
		...[...hadFiles]
			.filter((fileName) => !hasFiles.has(fileName))
			.map((fileName) => ({ type: 'removed', fileName }) as const),
	]
}

const TYPE_ORDER = { added: 0, updated: 1, removed: 2 } as const

/** What updating a server's modpack from one version to another changes, as the update dialog lists it. */
export class ServerPackChanges extends Query.Service<ServerPackChanges>()(
	'playing/ServerPackChanges',
	{
		args: { from: Schema.String, to: Schema.String },
		success: Schema.Struct({
			/** When the server's version came out, unless it could not be read. */
			published: Schema.NullOr(Schema.DateTimeUtc),
			items: Schema.Array(ContentDiffItem),
		}),
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Modrinth, (modrinth) =>
			Effect.fn('ServerPackChanges')(
				function* ({ from, to }) {
					const [current, latest] = yield* Effect.all(
						[modrinth.getVersion(from), modrinth.getVersion(to)],
						{ concurrency: 'unbounded' },
					)
					const changes = packChanges(current.dependencies, latest.dependencies)
					const found = <A extends { readonly id: string }, E>(
						ids: ReadonlyArray<string | null | undefined>,
						get: (ids: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<A>, E>,
					) => {
						const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))]
						return wanted.length === 0
							? Effect.succeed(new Map<string, A>())
							: Effect.map(get(wanted), (all) => new Map(all.map((each) => [each.id, each])))
					}
					const [projects, versions] = yield* Effect.all(
						[
							found(
								changes.map(({ projectId }) => projectId),
								(ids) => modrinth.api.projects.getProjects({ query: { ids } }),
							),
							found(
								changes.flatMap((each) => [each.from, each.to]),
								(ids) => modrinth.api.versions.getVersions({ query: { ids } }),
							),
						],
						{ concurrency: 'unbounded' },
					)
					const released = (version: Version | undefined) =>
						version === undefined ? 0 : DateTime.toEpochMillis(version.datePublished)
					const items = changes
						.map((change) => ({
							...change,
							project: projects.get(change.projectId ?? ''),
							current: versions.get(change.from ?? ''),
							next: versions.get(change.to ?? ''),
							external: change.projectId === undefined,
						}))
						.filter(({ project, external }) => external || project !== undefined)
						.toSorted(
							(a, b) =>
								Number(b.external) - Number(a.external) ||
								TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
								released(b.next ?? b.current) - released(a.next ?? a.current),
						)
						.map(({ type, external, fileName, project, current, next }): ContentDiffItem => ({
							type,
							external,
							projectName: project?.title,
							fileName,
							currentVersionName: current?.versionNumber,
							newVersionName: next?.versionNumber,
						}))
					return { published: latest.datePublished, items }
				},
				Effect.tapError((error) =>
					Effect.logWarning("Could not compare a server's modpack", error),
				),
				Effect.orElseSucceed(() => ({ published: null, items: [] })),
			),
		),
	)
}

/** Moves the instance to another version of its server's modpack, and answers once it is in place. */
export class UpdateServerPack extends Command.Service<UpdateServerPack>()(
	'playing/UpdateServerPack',
	{
		args: { instanceId: Schema.String, location: PackLocation, sandbox: Schema.Boolean },
		error: ActionFailed,
		invalidates: () => [LinkedModpackTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, location, sandbox }) =>
					Effect.gen(function* () {
						if (sandbox) yield* enableSandbox(engine, instanceId)
						yield* engine.InstallPackToExistingInstance({
							runId: SecureRandom.uuidV4Unsafe(),
							instanceId,
							location,
						})
					}).pipe(
						outlivePage,
						Effect.mapError(({ message }) => new ActionFailed({ reason: message })),
					),
		),
	)
}
