import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import { ModLoader } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import { HttpClient, HttpClientResponse } from 'effect/http'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { contentType } from '../content/install.ts'
import { Installation } from '../installation/InstallationSettings.ts'
import { outlivePage } from '../outlivePage.ts'
import { ActionFailed } from '../playing/commands.ts'
import { FollowProblem, followProblem } from '../sharing/follow-servers.ts'
import { PickedProject } from '../shell/new-instance.ts'
import { uploadModpack } from './files.ts'
import { makeChangeInstallation } from './installCommands.ts'
import { onCore } from './onCore.ts'
import { WorldChanges, worldProperties } from './world.ts'

/** What a server is set up with. */
export const SetupPlan = Schema.TaggedUnion({
	Loader: { installation: Installation },
	/** A mod, plugin or data pack, on the loader picked for it. */
	Project: { project: PickedProject, installation: Installation },
	Modpack: { versionId: Schema.String, title: Schema.String },
	ModpackFile: { path: Schema.String },
	/** The server keeps following the instance. */
	Instance: { id: Schema.String, name: Schema.String },
})
export type SetupPlan = typeof SetupPlan.Type

const Setup = {
	coreId: Schema.String,
	coreName: Schema.String,
	plan: SetupPlan,
	/** What is left out stays as the server has it. */
	world: WorldChanges,
}

interface SetUp {
	readonly coreId: string
	readonly coreName: string
	readonly serverId: string
	/** What the server runs now, or null when nothing is installed. */
	readonly loader: ModLoader | null
	readonly gameVersion: string | null
	/** It follows an App instance now. */
	readonly linked: boolean
	readonly plan: SetupPlan
	readonly world: WorldChanges
}

/** Runs `use` with a temporary `.mrpack` of these bytes, for the Core to be sent. */
const withPackFile = <A, E, R>(
	fs: FileSystem.FileSystem,
	bytes: Uint8Array,
	use: (path: string) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		fs.makeTempFile({ suffix: '.mrpack' }),
		(path) => fs.writeFile(path, bytes).pipe(Effect.andThen(use(path))),
		(path) => fs.remove(path).pipe(Effect.ignore),
	)

/**
 * Writes the world's properties, lets go of the instance followed, then installs what `plan` says.
 * What can be known to fail is checked first, so that a server is not left half changed.
 */
export const makeSetUp = Effect.gen(function* () {
	const cores = yield* Cores
	const desktop = yield* Desktop
	const session = yield* Session
	const engine = yield* Engine
	const modrinth = yield* Modrinth
	const http = yield* HttpClient.HttpClient
	const fs = yield* FileSystem.FileSystem
	const context = yield* engines
	const changeInstallation = yield* makeChangeInstallation
	// A Core takes a modpack as a file, so this computer downloads it first.
	const downloadPack = Effect.fn('setUpServer.downloadPack')(function* ({
		versionId,
		title,
	}: typeof SetupPlan.cases.Modpack.Type) {
		const { files } = yield* modrinth.getVersion(versionId)
		const file = files.find(({ primary }) => primary) ?? files[0]
		if (file === undefined)
			return yield* new ActionFailed({ reason: `${title} has no file to install.` })
		const response = yield* http
			.get(file.url)
			.pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))
		return new Uint8Array(yield* response.arrayBuffer)
	})
	return Effect.fn('setUpServer')(function* ({
		coreId,
		coreName,
		serverId,
		loader,
		gameVersion,
		linked,
		plan,
		world,
	}: SetUp) {
		const where = { _tag: 'Core', coreId, name: coreName } as const
		const runs = yield* onEngine(where, (on) => Stream.runHead(on.WatchWorkflows())).pipe(
			Effect.provideContext(context),
		)
		if (
			Option.getOrElse(runs, () => []).some(
				({ instanceId, status }) => instanceId === serverId && status._tag === 'Failed',
			)
		)
			return yield* new ActionFailed({
				reason: 'An install on this server failed. Retry or dismiss it first.',
			})
		const pack = plan._tag === 'Modpack' ? yield* downloadPack(plan) : null
		if (Object.keys(world).length > 0)
			yield* onCore(cores, coreId, (core) =>
				core.SetProperties({
					serverId,
					known: worldProperties(world, loader === null),
					custom: {},
				}),
			)
		if (linked && plan._tag !== 'Instance')
			yield* onEngine(where, (on) => on.UnlinkSharedInstance({ instanceId: serverId })).pipe(
				// Its instance never got a version onto it, so there is nothing to let go of.
				Effect.catchTags({ NotShareMember: () => Effect.void }),
				Effect.provideContext(context),
			)
		const install = (installation: Installation) =>
			changeInstallation({
				coreId,
				coreName,
				serverId,
				installation,
				// Mods for another loader or game version stop the server from starting.
				content:
					loader === null
						? 'keep'
						: loader !== installation.loader
							? 'disableAll'
							: gameVersion === installation.gameVersion
								? 'keep'
								: 'disableIncompatible',
			})
		const upload = (path: string) => uploadModpack(desktop, session, { coreId, serverId, path })
		yield* SetupPlan.match(plan, {
			Loader: ({ installation }) => install(installation),
			Project: Effect.fn('setUpServer.project')(function* ({ project, installation }) {
				yield* install(installation)
				yield* onEngine(where, (on) =>
					on.InstallProjectWithDependencies({
						instanceId: serverId,
						projectId: project.projectId,
						versionId: project.versionId,
						contentType: contentType(project.projectType),
					}),
				).pipe(Effect.provideContext(context))
			}),
			Modpack: () => (pack === null ? Effect.void : withPackFile(fs, pack, upload)),
			ModpackFile: ({ path }) => upload(path),
			Instance: Effect.fn('setUpServer.instance')(function* ({ id, name }) {
				const share = yield* engine.EnsureSharedInstance({ instanceId: id })
				yield* onCore(cores, coreId, (core) =>
					core.FollowInstance({
						serverId,
						instanceId: id,
						instanceName: name,
						sharedInstanceId: share.id,
						restart: false,
					}),
				)
			}),
		})
	})
})

const explain = Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
	Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
)

/** Sets up a server that is there, over what it has. */
export class SetUpServer extends Command.Service<SetUpServer>()('servers/SetUpServer', {
	args: {
		...Setup,
		serverId: Schema.String,
		loader: Schema.NullOr(ModLoader),
		gameVersion: Schema.NullOr(Schema.String),
		linked: Schema.Boolean,
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(makeSetUp, (setUp) => (args) => setUp(args).pipe(outlivePage, explain)),
	)
}

/** How making a server ended. */
export const Creation = Schema.TaggedUnion({
	/** The Core's owner has to accept Minecraft's EULA first. */
	NeedsEula: { url: Schema.String },
	Created: { serverId: Schema.String },
	/** It is there, and empty: setting it up failed. */
	NotSetUp: { serverId: Schema.String },
})

/** The Core made no server. */
class NotCreated extends Schema.TaggedError<NotCreated>()('NotCreated', {
	problem: FollowProblem,
}) {}

/** `name`, or "New server 2", "New server 3" and so on while a server in `taken` has it. */
export const freeServerName = (name: string, taken: ReadonlyArray<string>) => {
	const used = new Set(taken.map((each) => each.trim().toLowerCase()))
	let free = name
	for (let number = 2; used.has(free.toLowerCase()); number += 1) free = `${name} ${number}`
	return free
}

/**
 * Makes a server on a Core and sets it up, or leaves it empty without a `plan`. It is called
 * `name`, numbered when the Core has a server of that name. `acceptEula` accepts Minecraft's EULA
 * first.
 */
export class CreateServer extends Command.Service<CreateServer>()('servers/CreateServer', {
	args: {
		...Setup,
		plan: Schema.NullOr(SetupPlan),
		name: Schema.String,
		acceptEula: Schema.Boolean,
	},
	success: Creation,
	error: NotCreated,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const setUp = yield* makeSetUp
			return ({ name, acceptEula, plan, ...setup }) =>
				Effect.gen(function* () {
					const made = yield* onCore(cores, setup.coreId, (core) =>
						Effect.gen(function* () {
							if (acceptEula) yield* core.AcceptEula()
							const servers = yield* Stream.runHead(core.WatchServers())
							const taken = Option.getOrElse(servers, () => []).map((server) => server.name)
							return yield* core.CreateServer({ name: freeServerName(name, taken) }).pipe(
								Effect.catchTags({
									EulaNotAccepted: () =>
										Effect.map(core.GetEula(), ({ url }) => Creation.cases.NeedsEula.make({ url })),
								}),
							)
						}),
					)
					if ('url' in made) return made
					const { serverId } = made
					if (plan === null) return Creation.cases.Created.make({ serverId })
					return yield* setUp({
						...setup,
						plan,
						serverId,
						loader: null,
						gameVersion: null,
						linked: false,
					}).pipe(
						Effect.as(Creation.cases.Created.make({ serverId })),
						Effect.tapCause((cause) => Effect.logWarning('Could not set up the server', cause)),
						Effect.catchCause(() => Effect.succeed(Creation.cases.NotSetUp.make({ serverId }))),
					)
				}).pipe(
					Effect.tapCause((cause) => Effect.logError('Could not create the server', cause)),
					Effect.mapError(({ _tag }) => new NotCreated({ problem: followProblem(_tag) })),
				)
		}),
	)
}

/** Installs a dropped `.mrpack` over a server's modpack. */
export class UploadPackFile extends Command.Service<UploadPackFile>()('servers/UploadPackFile', {
	args: { coreId: Schema.String, serverId: Schema.String, file: Schema.instanceOf(File) },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const session = yield* Session
			const fs = yield* FileSystem.FileSystem
			return ({ coreId, serverId, file }) =>
				Effect.promise(() => file.arrayBuffer()).pipe(
					Effect.flatMap((buffer) =>
						withPackFile(fs, new Uint8Array(buffer), (path) =>
							uploadModpack(desktop, session, { coreId, serverId, path }),
						),
					),
					explain,
				)
		}),
	)
}
