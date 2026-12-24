import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import { ModLoader } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import { HttpClient, HttpClientResponse } from 'effect/http'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { contentType } from '../content/install.ts'
import { Installation } from '../installation/InstallationSettings.ts'
import { ActionFailed } from '../playing/commands.ts'
import { PickedProject } from '../shell/new-instance.ts'
import { uploadModpack } from './files.ts'
import { makeChangeInstallation } from './installCommands.ts'
import { onCore } from './onCore.ts'
import { World, worldProperties } from './world.ts'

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

const Setup = { coreId: Schema.String, coreName: Schema.String, plan: SetupPlan, world: World }

interface SetUp {
	readonly coreId: string
	readonly coreName: string
	readonly serverId: string
	/** What the server runs now, or null when nothing is installed. */
	readonly loader: ModLoader | null
	/** It follows an App instance now. */
	readonly linked: boolean
	readonly plan: SetupPlan
	readonly world: World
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

/** Writes the world's properties, lets go of the instance followed, then installs what `plan` says. */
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
	return Effect.fn('setUpServer')(function* ({
		coreId,
		coreName,
		serverId,
		loader,
		linked,
		plan,
		world,
	}: SetUp) {
		const where = { _tag: 'Core', coreId, name: coreName } as const
		yield* onCore(cores, coreId, (core) =>
			core.SetProperties({ serverId, known: worldProperties(world, loader === null), custom: {} }),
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
				// Mods for another loader stop the server from starting.
				content: loader === null || loader === installation.loader ? 'keep' : 'disableAll',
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
						versionId: null,
						contentType: contentType(project.projectType),
					}),
				).pipe(Effect.provideContext(context))
			}),
			// A Core takes a modpack as a file, so this computer downloads it first.
			Modpack: Effect.fn('setUpServer.modpack')(function* ({ versionId, title }) {
				const { files } = yield* modrinth.getVersion(versionId)
				const file = files.find(({ primary }) => primary) ?? files[0]
				if (file === undefined)
					return yield* new ActionFailed({ reason: `${title} has no file to install.` })
				const response = yield* http
					.get(file.url)
					.pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))
				const bytes = new Uint8Array(yield* response.arrayBuffer)
				yield* withPackFile(fs, bytes, upload)
			}),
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
		linked: Schema.Boolean,
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(makeSetUp, (setUp) => (args) => setUp(args).pipe(explain)),
	)
}

/** How making a server ended. */
export const Creation = Schema.TaggedUnion({
	/** The Core's owner has to accept Minecraft's EULA first. */
	NeedsEula: { url: Schema.String },
	Created: { serverId: Schema.String },
	/** It is there, and empty: setting it up failed. */
	NotSetUp: { serverId: Schema.String, reason: Schema.String },
})

/** Makes a server on a Core and sets it up. `acceptEula` accepts Minecraft's EULA first. */
export class CreateServer extends Command.Service<CreateServer>()('servers/CreateServer', {
	args: { ...Setup, name: Schema.String, acceptEula: Schema.Boolean },
	success: Creation,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const setUp = yield* makeSetUp
			return ({ name, acceptEula, ...setup }) =>
				Effect.gen(function* () {
					const made = yield* onCore(cores, setup.coreId, (core) =>
						Effect.gen(function* () {
							if (acceptEula) yield* core.AcceptEula()
							return yield* core.CreateServer({ name }).pipe(
								Effect.catchTags({
									EulaNotAccepted: () =>
										Effect.map(core.GetEula(), ({ url }) => Creation.cases.NeedsEula.make({ url })),
								}),
							)
						}),
					)
					if ('url' in made) return made
					const { serverId } = made
					return yield* setUp({ ...setup, serverId, loader: null, linked: false }).pipe(
						Effect.as(Creation.cases.Created.make({ serverId })),
						Effect.tapCause((cause) => Effect.logWarning('Could not set up the server', cause)),
						Effect.catchCause((cause) =>
							Effect.succeed(
								Creation.cases.NotSetUp.make({ serverId, reason: causeMessage(cause) }),
							),
						),
					)
				}).pipe(explain)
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
