import type { ModrinthProjectV3 } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { makeQuestion } from '@amberite/effect-ui/providers/question'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Layer, Schema } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import { ShowError } from '../composables/use-error.ts'
import { trackEvent } from '../helpers/analytics.ts'
import { get_project, get_project_v3, get_version } from '../helpers/cache.ts'
import {
	install_create_instance,
	install_create_modpack_instance,
	install_existing_instance,
	installJobInstanceId,
	wait_for_install_job,
} from '../helpers/install.ts'
import { edit, get, list } from '../helpers/instance.ts'
import type { GameInstance } from '../helpers/types.ts'
import {
	ensureManagedServerWorldExists,
	getServerAddress,
	start_join_server,
} from '../helpers/worlds.ts'

/** Server projects whose instance is being created or updated, so their Play button waits. */
export const installingServerProjectsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
	Atom.keepAlive,
)

/** `injectServerInstall().installingServerProjects`; `isServerInstalling` is `includes`. */
export const InstallingServerProjectsKey = UiAtom.share(installingServerProjectsAtom, {
	name: 'InstallingServerProjects',
})

export type InstallToPlayAnswer = 'installed' | 'dismissed'
export type UpdateToPlayAnswer = 'updated' | 'dismissed'

/** The root's `InstallToPlayModal`: installs a server's modpack, answering once it did. */
export const installToPlay = makeQuestion<
	{ readonly project: ModrinthProjectV3; readonly modpackVersionId: string | null },
	InstallToPlayAnswer
>('ServerInstallToPlay', 'dismissed')

/** The root's `UpdateToPlayModal`: moves an instance to the server's modpack version. */
export const updateToPlay = makeQuestion<
	{ readonly instance: GameInstance; readonly activeVersionId: string | null },
	UpdateToPlayAnswer
>('ServerUpdateToPlay', 'dismissed')

/** The root's `AddServerToInstanceModal`. It answers nothing. */
export const addServerToInstance = makeQuestion<
	{ readonly serverName: string; readonly serverAddress: string },
	'dismissed'
>('AddServerToInstance', 'dismissed')

/** What a server project's v3 data says about playing it. */
interface ServerProjectInfo {
	readonly isServer: boolean
	readonly address: string | null
	readonly content:
		| { readonly kind: 'vanilla'; readonly recommendedGameVersion: string }
		| { readonly kind: 'modpack'; readonly versionId: string }
		| null
}

const field = (value: unknown, key: string): unknown =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? Reflect.get(value, key)
		: undefined

const stringField = (value: unknown, key: string) => {
	const found = field(value, key)
	return typeof found === 'string' ? found : null
}

/** Reads the server fields the old code read off `Labrinth.Projects.v3.Project`. */
export const readServerProject = (project: ModrinthProjectV3 | null): ServerProjectInfo => {
	const javaServer = field(project, 'minecraft_java_server')
	const content = field(javaServer, 'content')
	const kind = stringField(content, 'kind')
	const versionId = stringField(content, 'version_id')
	const recommendedGameVersion = stringField(content, 'recommended_game_version')
	return {
		isServer: field(project, 'minecraft_server') != null,
		address: getServerAddress({ address: stringField(javaServer, 'address') }),
		content:
			kind === 'vanilla' && recommendedGameVersion
				? { kind, recommendedGameVersion }
				: kind === 'modpack' && versionId
					? { kind, versionId }
					: null,
	}
}

const startInstalling = (registry: AtomRegistry.AtomRegistry, projectId: string) =>
	registry.update(installingServerProjectsAtom, (ids) =>
		ids.includes(projectId) ? ids : [...ids, projectId],
	)

const stopInstalling = (registry: AtomRegistry.AtomRegistry, projectId: string) =>
	registry.update(installingServerProjectsAtom, (ids) => ids.filter((id) => id !== projectId))

/** A failed install job, as the Commands' error. */
const waitForJob = (jobId: string) =>
	wait_for_install_job(jobId).pipe(
		Effect.mapError((failed) => ApiCallError.of(0, 'internal_error', failed.message)),
	)

const projects = (projectId: string) =>
	Effect.all([get_project(projectId, 'bypass'), get_project_v3(projectId, 'bypass')], {
		concurrency: 'unbounded',
	})

const findInstalledInstance = (projectId: string) =>
	Effect.map(list(), (packs) => packs.find((pack) => pack.link?.project_id === projectId) ?? null)

const createVanillaInstance = (
	project: { readonly id: string; readonly title: string; readonly raw_icon_url: string | null },
	gameVersion: string,
	serverAddress: string | null,
) =>
	Effect.gen(function* () {
		const job = yield* install_create_instance({
			name: project.title,
			gameVersion,
			loader: 'vanilla',
			loaderVersion: null,
			iconPath: project.raw_icon_url,
			link: { type: 'server_project', project_id: project.id },
		})
		const instanceId = installJobInstanceId(job)
		if (!instanceId) return null
		yield* waitForJob(job.job_id)
		yield* ensureManagedServerWorldExists(instanceId, project.title, serverAddress)
		return instanceId
	})

const updateVanillaGameVersion = (instance: GameInstance, gameVersion: string) =>
	instance.game_version === gameVersion
		? Effect.void
		: Effect.gen(function* () {
				yield* edit(instance.id, { game_version: gameVersion })
				const job = yield* install_existing_instance(instance.id, false)
				yield* waitForJob(job.job_id)
			})

// PORT: features/sandbox/enable-instance-sandbox.ts `enableInstanceSandbox`; use its port once it
// lands.
const enableInstanceSandbox = (instanceId: string) =>
	Effect.gen(function* () {
		const instance = yield* get(instanceId)
		if (!instance) return
		yield* edit(instanceId, { sandbox: { ...instance.sandbox, mode: 'unrecognized' } })
	})

/**
 * Installs a server project's modpack. Its instance links the server project as `project_id`
 * and the modpack's version as `version_id`; the modpack may belong to another project.
 */
const installServerProject = (serverProjectId: string, sandbox: boolean) =>
	Effect.gen(function* () {
		const [project, projectV3] = yield* projects(serverProjectId)
		const server = readServerProject(projectV3)
		if (!project || server.content?.kind !== 'modpack') return

		const contentVersionId = server.content.versionId
		const contentVersion = yield* get_version(contentVersionId, 'bypass')
		if (!contentVersion) return
		const contentProjectId = contentVersion.project_id

		const job = yield* install_create_modpack_instance(
			{
				type: 'fromVersionId',
				project_id: contentProjectId,
				version_id: contentVersionId,
				title: project.title,
				icon_url: project.raw_icon_url,
			},
			{
				name: project.title,
				link: {
					type: 'server_project_modpack',
					server_project_id: serverProjectId,
					content_project_id: contentProjectId,
					content_version_id: contentVersionId,
					project_id: serverProjectId,
					version_id: contentVersionId,
				},
			},
		)
		const instanceId = installJobInstanceId(job)
		if (!instanceId) return
		if (sandbox) yield* enableInstanceSandbox(instanceId)
		yield* waitForJob(job.job_id)
		yield* ensureManagedServerWorldExists(instanceId, project.title, server.address)
	})

/**
 * "Play" on a server project: installs or updates what the server needs (asking through the
 * root's modals for modpacks), adds the server to the instance's worlds, then joins it.
 */
const playServerProject = (projectId: string) =>
	Effect.gen(function* () {
		const registry = yield* AtomRegistry.AtomRegistry
		const showError = yield* ShowError

		/** Runs `work` once per project at a time, marking the project as installing meanwhile. */
		const whileInstalling = <A, E, R>(work: Effect.Effect<A, E, R>) =>
			Effect.suspend(() =>
				registry.get(installingServerProjectsAtom).includes(projectId)
					? Effect.void
					: Effect.sync(() => startInstalling(registry, projectId)).pipe(
							Effect.andThen(work),
							Effect.asVoid,
							Effect.ensuring(Effect.sync(() => stopInstalling(registry, projectId))),
						),
			)

		const joinServer = (instance: GameInstance, serverAddress: string | null) =>
			!serverAddress
				? Effect.void
				: start_join_server(instance.id, serverAddress).pipe(
						Effect.andThen(
							Effect.sync(() =>
								trackEvent('InstanceStart', {
									loader: instance.loader,
									game_version: instance.game_version,
									source: 'ServerProject',
								}),
							),
						),
						Effect.catch((error) => {
							console.error(error)
							return showError({
								error,
								context: { instanceId: instance.id },
								closable: true,
								source: null,
							})
						}),
					)

		// PORT: the "Install complete" and "Update complete" popups, whose "Launch game" runs
		// `joinServer` and "Instance" opens the instance (UB14 owns the popup notification manager).
		const showInstalled = (_instance: GameInstance, _serverAddress: string | null) => Effect.void
		const showUpdated = (_instance: GameInstance, _serverAddress: string | null) => Effect.void

		const [project, projectV3] = yield* projects(projectId)
		const server = readServerProject(projectV3)
		if (!project || !projectV3 || !server.isServer) {
			console.warn('playServerProject failed: project is not a server project')
			return
		}
		const { address, content } = server
		const instance = yield* findInstalledInstance(project.id)

		if (!instance) {
			if (content?.kind === 'vanilla') {
				yield* whileInstalling(
					Effect.gen(function* () {
						const instanceId = yield* createVanillaInstance(
							project,
							content.recommendedGameVersion,
							address,
						)
						const created = instanceId ? yield* get(instanceId) : null
						if (created) yield* showInstalled(created, address)
					}),
				)
			} else if (content?.kind === 'modpack') {
				const ask = yield* installToPlay.asker
				const answer = yield* ask({ project: projectV3, modpackVersionId: content.versionId })
				if (answer !== 'installed') return
				const installed = yield* findInstalledInstance(project.id)
				if (installed) yield* showInstalled(installed, address)
			}
			return
		}

		yield* ensureManagedServerWorldExists(instance.id, project.title, address)

		if (content?.kind === 'modpack' && instance.link?.version_id !== content.versionId) {
			const ask = yield* updateToPlay.asker
			const answer = yield* ask({ instance, activeVersionId: content.versionId })
			if (answer === 'updated') yield* showUpdated(instance, address)
			return
		}
		if (content?.kind === 'vanilla' && instance.game_version !== content.recommendedGameVersion) {
			yield* whileInstalling(
				Effect.andThen(
					updateVanillaGameVersion(instance, content.recommendedGameVersion),
					showUpdated(instance, address),
				),
			)
			return
		}

		yield* joinServer(instance, address)
	})

/** "Play" on a server project. */
export class PlayServerProject extends Command.Service<PlayServerProject>()(
	'app/server-install/Play',
	{ args: { projectId: Schema.String }, error: ApiCallError },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Local | AtomRegistry.AtomRegistry | ShowError>(),
			(context) =>
				({ projectId }) =>
					Effect.provide(playServerProject(projectId), context),
		),
	)
}

/** The install-to-play modal's install: creates the server's modpack instance. */
export class InstallServerProject extends Command.Service<InstallServerProject>()(
	'app/server-install/Install',
	{
		args: { serverProjectId: Schema.String, sandbox: Schema.optional(Schema.Boolean) },
		error: ApiCallError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ serverProjectId, sandbox }) =>
					installServerProject(serverProjectId, sandbox ?? false).pipe(
						Effect.provideService(Local, local),
					),
		),
	)
}

/** Marks a server project as installing, for an install another modal runs. */
export class StartInstallingServer extends Command.Service<StartInstallingServer>()(
	'app/server-install/Start',
	{ args: { projectId: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			AtomRegistry.AtomRegistry,
			(registry) =>
				({ projectId }) =>
					Effect.sync(() => startInstalling(registry, projectId)),
		),
	)
}

export class StopInstallingServer extends Command.Service<StopInstallingServer>()(
	'app/server-install/Stop',
	{ args: { projectId: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			AtomRegistry.AtomRegistry,
			(registry) =>
				({ projectId }) =>
					Effect.sync(() => stopInstalling(registry, projectId)),
		),
	)
}

/** `showAddServerToInstanceModal`: opens the root's modal and returns once it closes. */
export class ShowAddServerToInstance extends Command.Service<ShowAddServerToInstance>()(
	'app/server-install/ShowAddServerToInstance',
	{ args: { serverName: Schema.String, serverAddress: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(addServerToInstance.asker, (ask) => (request) => Effect.asVoid(ask(request))),
	)
}

export const ServerInstallLayers = Layer.mergeAll(
	PlayServerProject.layer,
	InstallServerProject.layer,
	StartInstallingServer.layer,
	StopInstallingServer.layer,
	ShowAddServerToInstance.layer,
)
