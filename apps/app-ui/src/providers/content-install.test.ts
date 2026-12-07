import type { ModrinthVersion, ResolveContentPlan } from '@amberite/contracts/engine'
import { Deferred, Effect, Fiber, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { describe, expect, it } from 'vite-plus/test'

import {
	type ContentInstallIOShape,
	type ContentInstallState,
	contentInstallAtom,
	contentInstallModpackDuplicate,
	findPreferredVersion,
	type InstallListener,
	type InstanceSummary,
	makeContentInstall,
	type ProjectSummary,
	sortLoaders,
} from './content-install.ts'

const version = (
	id: string,
	{
		game_versions = ['1.21'],
		loaders = ['fabric'],
		version_type = 'release',
		date_published = '2024-01-01T00:00:00Z',
	}: Partial<
		Pick<ModrinthVersion, 'game_versions' | 'loaders' | 'version_type' | 'date_published'>
	> = {},
): ModrinthVersion => ({
	id,
	project_id: 'sodium',
	author_id: 'author',
	featured: false,
	name: id,
	version_number: id,
	changelog: null,
	changelog_url: null,
	date_published,
	downloads: 0,
	version_type,
	files: [{ hashes: {}, url: '', filename: `${id}.jar`, primary: true, size: 1, file_type: null }],
	dependencies: [],
	game_versions,
	loaders,
})

const project = (id: string, overrides: Partial<ProjectSummary> = {}): ProjectSummary => ({
	id,
	slug: id,
	title: id,
	project_type: 'mod',
	versions: [],
	icon_url: null,
	raw_icon_url: null,
	organization: null,
	team: 'team',
	...overrides,
})

const instance = (id: string, overrides: Partial<InstanceSummary> = {}): InstanceSummary => ({
	id,
	name: id,
	game_version: '1.21',
	loader: 'fabric',
	update_channel: 'release',
	link: null,
	...overrides,
})

const plan = (primary: string, ...dependencies: string[]): ResolveContentPlan => ({
	primary: { project_id: primary, version_id: `${primary}-v`, dependent_on_version_id: null },
	dependencies: dependencies.map((id) => ({
		project_id: id,
		version_id: `${id}-v`,
		dependent_on_version_id: null,
	})),
	skipped: [],
})

/** A fake App: one project with its versions, a few instances, and a record of what was asked. */
const makeWorld = () => {
	const calls: string[] = []
	const errors: unknown[] = []
	const world = {
		projects: new Map<string, ProjectSummary>(),
		versions: new Map<string, ModrinthVersion>(),
		instances: [instance('survival'), instance('old', { game_version: '1.20' })],
		files: {} as Record<string, { metadata: { project_id: string; version_id: string } | null }>,
		plans: new Map<string, ResolveContentPlan>(),
		/** Holds `getProjects` until released, to finish an install before its plan's details. */
		holdDetails: null as Deferred.Deferred<void> | null,
	}
	const io: ContentInstallIOShape = {
		getProject: (id) => Effect.succeed(world.projects.get(id) ?? null),
		getProjects: (ids) =>
			Effect.map(world.holdDetails ? Deferred.await(world.holdDetails) : Effect.void, () =>
				ids.flatMap((id) => world.projects.get(id) ?? []),
			),
		getVersions: (ids) => Effect.succeed(ids.flatMap((id) => world.versions.get(id) ?? [])),
		getOrganization: () => Effect.succeed(null),
		getTeam: () =>
			Effect.succeed([
				{
					is_owner: true,
					user: {
						id: 'u1',
						username: 'jellysquid',
						avatar_url: null,
						bio: null,
						created: '',
						role: 'owner',
						badges: 0,
					},
				},
			]),
		getGameVersions: Effect.succeed([
			{ version: '1.21', version_type: 'release' },
			{ version: '24w10a', version_type: 'snapshot' },
			{ version: '1.20', version_type: 'release' },
		]),
		listInstances: Effect.sync(() => world.instances),
		getInstance: (id) => Effect.succeed(world.instances.find((i) => i.id === id) ?? null),
		getInstanceProjects: () => Effect.sync(() => world.files),
		getInstallCandidates: () =>
			Effect.succeed(
				world.instances.map((i) => ({
					id: i.id,
					name: i.name,
					icon_path: null,
					game_version: i.game_version,
					loader: i.loader,
					update_channel: i.update_channel,
					installed: false,
					compatible: i.game_version === '1.21',
				})),
			),
		installWithDependencies: (instanceId, request) =>
			Effect.sync(() => {
				calls.push(`install ${instanceId} ${request.project_id}@${request.version_id}`)
				return world.plans.get(request.project_id) ?? plan(request.project_id)
			}),
		addProjectFromVersion: (instanceId, versionId) =>
			Effect.sync(() => {
				calls.push(`add ${instanceId} ${versionId}`)
				return 'mods/file.jar'
			}),
		removeProject: (instanceId, path) =>
			Effect.sync(() => void calls.push(`remove ${instanceId} ${path}`)),
		createInstance: (request) =>
			Effect.sync(() => {
				calls.push(`create ${request.name}`)
				return {
					job_id: 'job',
					instance_id: 'created',
					target: { type: 'new_instance', instance_id: null },
				}
			}),
		createModpackInstance: (location) =>
			Effect.sync(() => {
				calls.push(`create pack ${location.type === 'fromVersionId' ? location.version_id : ''}`)
				return {
					job_id: 'job',
					instance_id: 'pack',
					target: { type: 'new_instance', instance_id: null },
				}
			}),
		waitForInstallJob: () => Effect.void,
		instanceIconUrl: () => null,
		skipNonEssentialWarnings: Effect.succeed(false),
		openInstance: (id) => Effect.sync(() => void calls.push(`open ${id}`)),
		handleError: (error) => Effect.sync(() => void errors.push(error)),
		trackEvent: () => Effect.void,
	}
	return { world, io, calls, errors }
}

/** A listener that records what the old callbacks were called with. */
const recorder = () => {
	const heard: string[] = []
	const listener: InstallListener = {
		callback: (versionId, ids) =>
			heard.push(versionId ? `settled ${versionId} [${ids?.join(',') ?? ''}]` : 'settled'),
		createdInstance: (id) => heard.push(`created ${id}`),
		end: () => heard.push('end'),
	}
	return { heard, listener }
}

const run = <A, E>(
	test: (
		setup: ReturnType<typeof makeWorld> & {
			readonly registry: AtomRegistry.AtomRegistry
			readonly state: () => ContentInstallState
		},
	) => Effect.Effect<A, E, AtomRegistry.AtomRegistry | Scope.Scope>,
) => {
	const setup = makeWorld()
	return Effect.runPromise(
		Effect.gen(function* () {
			const registry = yield* AtomRegistry.AtomRegistry
			return yield* test({ ...setup, registry, state: () => registry.get(contentInstallAtom) })
		}).pipe(Effect.scoped, Effect.provide(AtomRegistry.layer)),
	)
}

const sodium = project('sodium', { versions: ['new', 'beta', 'legacy'] })
const versions = [
	version('new', { date_published: '2024-03-01T00:00:00Z' }),
	version('beta', { date_published: '2024-04-01T00:00:00Z', version_type: 'beta' }),
	version('legacy', { game_versions: ['1.20'], date_published: '2023-01-01T00:00:00Z' }),
]

const seed = (world: ReturnType<typeof makeWorld>['world']) => {
	world.projects.set(sodium.id, sodium)
	for (const v of versions) world.versions.set(v.id, v)
}

describe('picking a version', () => {
	it('takes the newest on the instance channel, falling back to less stable ones', () => {
		expect(findPreferredVersion(versions, sodium, instance('a'))?.id).toBe('new')
		expect(
			findPreferredVersion([versions[1]!], sodium, instance('a', { update_channel: 'release' }))
				?.id,
		).toBe('beta')
		expect(findPreferredVersion(versions, sodium, instance('a', { loader: 'forge' }))).toBe(
			undefined,
		)
	})

	it('orders loaders as the modal lists them', () => {
		expect(sortLoaders(['forge', 'paper', 'fabric', 'bukkit', 'vanilla'])).toEqual([
			'vanilla',
			'fabric',
			'forge',
			'bukkit',
			'paper',
		])
	})
})

describe('the content install flow', () => {
	it('opens the modal with the instances, and installs into one once the App finishes', () =>
		run(({ world, io, calls, state }) =>
			Effect.gen(function* () {
				seed(world)
				world.plans.set('sodium', plan('sodium', 'fabric-api'))
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()

				yield* flow.install({ projectId: 'sodium', source: 'SearchCard' }, listener)
				expect(state().modal).toEqual({ open: true, shown: 1 })
				expect(state().loading).toBe(false)
				expect(state().instances.map((i) => [i.id, i.compatible])).toEqual([
					['survival', true],
					['old', false],
				])
				expect(state().defaultTab).toBe('existing')
				expect(state().compatibleLoaders).toEqual(['fabric'])
				expect(state().gameVersions).toEqual(['1.21', '1.20'])
				expect([...state().releaseGameVersions]).toEqual(['1.21', '1.20'])

				const installing = yield* Effect.forkChild(flow.installToInstance('survival'))
				yield* Effect.yieldNow
				expect(calls).toEqual(['install survival sodium@new'])
				expect(state().instances[0]?.installing).toBe(true)
				expect(
					state()
						.installingItems.get('survival')
						?.map((i) => i.file_name),
				).toEqual(['__installing_sodium', '__installing_fabric-api'])
				// The owner lookup runs in the background, a turn behind the placeholder.
				yield* Effect.yieldNow
				expect(state().installingItems.get('survival')?.[0]?.owner?.name).toBe('jellysquid')

				yield* flow.handleInstanceEvent({
					instance_id: 'survival',
					event: 'content_install_finished',
					project_ids: ['sodium', 'fabric-api'],
				})
				yield* Fiber.join(installing)
				expect(state().instances[0]).toMatchObject({ installed: true, installing: false })
				expect(state().installingItems.has('survival')).toBe(false)
				expect(state().installRevisionByInstance.get('survival')).toBe(1)
				expect(heard).toEqual(['settled new [sodium,fabric-api]'])

				yield* flow.cancel
				expect(state().modal.open).toBe(false)
				expect(heard).toEqual(['settled new [sodium,fabric-api]', 'settled'])
			}),
		))

	it('opens on the new instance tab when no instance can take the project', () =>
		run(({ world, io, state }) =>
			Effect.gen(function* () {
				seed(world)
				world.instances = [instance('old', { game_version: '1.20' })]
				const flow = yield* makeContentInstall(io)
				yield* flow.install({ projectId: 'sodium' }, recorder().listener)
				expect(state().defaultTab).toBe('new')
			}),
		))

	it('reports a background failure and leaves the instance uninstalled', () =>
		run(({ world, io, errors, state }) =>
			Effect.gen(function* () {
				seed(world)
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()
				yield* flow.install({ projectId: 'sodium' }, listener)

				const installing = yield* Effect.forkChild(flow.installToInstance('survival'))
				yield* Effect.yieldNow
				yield* flow.handleInstanceEvent({
					instance_id: 'survival',
					event: 'content_install_failed',
					project_ids: ['sodium'],
					message: 'Download failed',
				})
				yield* Fiber.join(installing)

				expect(errors).toEqual(['Download failed'])
				expect(state().instances[0]).toMatchObject({ installed: false, installing: false })
				expect(state().installFailureRevisionByInstance.get('survival')).toBe(1)
				expect(state().installRevisionByInstance.get('survival')).toBe(1)
				expect(state().installingItems.has('survival')).toBe(false)
				expect(heard).toEqual([])
			}),
		))

	it('adds no placeholders after an install that finished before its details arrived', () =>
		run(({ world, io, state }) =>
			Effect.gen(function* () {
				seed(world)
				world.plans.set('sodium', plan('sodium', 'fabric-api'))
				world.holdDetails = yield* Deferred.make<void>()
				const flow = yield* makeContentInstall(io)
				yield* flow.install({ projectId: 'sodium' }, recorder().listener)

				const installing = yield* Effect.forkChild(flow.installToInstance('survival'))
				yield* Effect.yieldNow
				yield* flow.handleInstanceEvent({
					instance_id: 'survival',
					event: 'content_install_finished',
					project_ids: ['sodium', 'fabric-api'],
				})
				yield* Deferred.succeed(world.holdDetails, undefined)
				yield* Fiber.join(installing)

				expect(state().installingItems.has('survival')).toBe(false)
				expect(state().instances[0]?.installed).toBe(true)
			}),
		))

	it('installs straight into a given instance, replacing the project it already has', () =>
		run(({ world, io, calls }) =>
			Effect.gen(function* () {
				seed(world)
				world.files = {
					'mods/sodium-old.jar': { metadata: { project_id: 'sodium', version_id: 'old' } },
					'mods/other.jar': { metadata: { project_id: 'other', version_id: 'x' } },
				}
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()

				const installing = yield* Effect.forkChild(
					flow.install({ projectId: 'sodium', instanceId: 'survival' }, listener),
				)
				yield* Effect.yieldNow
				yield* flow.handleInstanceEvent({
					instance_id: 'survival',
					event: 'content_install_finished',
					project_ids: ['sodium'],
				})
				yield* Fiber.join(installing)

				expect(calls).toEqual([
					'remove survival mods/sodium-old.jar',
					'install survival sodium@new',
				])
				expect(heard).toEqual(['settled new [sodium]', 'end'])
			}),
		))

	it('warns when no version fits the instance, and installs the picked one alone', () =>
		run(({ world, io, calls, state }) =>
			Effect.gen(function* () {
				seed(world)
				world.instances = [instance('forge-pack', { loader: 'forge' })]
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()

				yield* flow.install({ projectId: 'sodium', instanceId: 'forge-pack' }, listener)
				expect(state().incompatibilityWarning).toMatchObject({
					open: true,
					shown: 1,
					initialVersionId: 'beta',
					currentLoader: 'forge',
					message:
						'No available versions match forge 1.21. Select a version to install anyway. Dependencies will not be installed automatically.',
				})

				yield* flow.installIncompatibleVersion('new')
				expect(calls).toEqual(['add forge-pack new'])
				expect(state().incompatibilityWarning).toMatchObject({ open: false, installing: false })
				expect(state().installRevisionByInstance.get('forge-pack')).toBe(1)
				expect(state().installingItems.has('forge-pack')).toBe(false)

				// The modal sends cancel as it hides: nothing more is reported.
				yield* flow.cancelIncompatibilityWarning
				expect(heard).toEqual(['settled new [sodium]', 'end'])
			}),
		))

	it('reports nothing installed when the warning is dismissed', () =>
		run(({ world, io }) =>
			Effect.gen(function* () {
				seed(world)
				world.instances = [instance('forge-pack', { loader: 'forge' })]
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()
				yield* flow.install({ projectId: 'sodium', instanceId: 'forge-pack' }, listener)
				yield* flow.cancelIncompatibilityWarning
				expect(heard).toEqual(['settled', 'end'])
			}),
		))

	it('asks before installing a modpack twice, and creates it on "create anyway"', () =>
		run(({ world, io, calls, registry }) =>
			Effect.gen(function* () {
				world.projects.set(
					'pack',
					project('pack', { project_type: 'modpack', versions: ['p1', 'p2'] }),
				)
				world.instances = [
					instance('existing', {
						name: 'My pack',
						link: { type: 'modrinth_modpack', project_id: 'pack', version_id: 'p1' },
					}),
				]
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()

				const installing = yield* Effect.forkChild(
					flow.install({ projectId: 'pack', source: 'ProjectPage' }, listener),
				)
				yield* Effect.yieldNow
				const asked = registry.get(contentInstallModpackDuplicate.Key.atom)
				expect(asked).toMatchObject({
					_tag: 'Asking',
					request: { instanceName: 'My pack', instanceId: 'existing' },
				})
				registry.set(contentInstallModpackDuplicate.Key.atom, {
					_tag: 'Answered',
					id: asked._tag === 'Asking' ? asked.id : 0,
					answer: 'create-anyway',
				})
				yield* Fiber.join(installing)

				expect(calls).toEqual(['create pack p2'])
				expect(heard).toEqual(['created pack', 'settled p2 []', 'end'])
			}),
		))

	it('hands the flow to the next install, ending the one before', () =>
		run(({ world, io }) =>
			Effect.gen(function* () {
				seed(world)
				const flow = yield* makeContentInstall(io)
				const first = recorder()
				const second = recorder()
				yield* flow.install({ projectId: 'sodium' }, first.listener)
				yield* flow.install({ projectId: 'sodium' }, second.listener)
				yield* flow.cancel
				expect(first.heard).toEqual(['end'])
				expect(second.heard).toEqual(['settled'])
			}),
		))

	it('creates an instance with the project and opens it', () =>
		run(({ world, io, calls, state }) =>
			Effect.gen(function* () {
				seed(world)
				const flow = yield* makeContentInstall(io)
				const { heard, listener } = recorder()
				yield* flow.install({ projectId: 'sodium' }, listener)

				yield* flow.createAndInstall({
					name: 'Fresh',
					iconPath: null,
					iconPreviewUrl: null,
					loader: 'fabric',
					gameVersion: '1.20',
				})
				expect(calls).toEqual(['create Fresh', 'install created sodium@legacy', 'open created'])
				expect(
					state()
						.installingItems.get('created')
						?.map((i) => i.file_name),
				).toEqual(['__installing_sodium'])
				expect(state().modal.open).toBe(false)
				expect(heard).toEqual(['settled legacy [sodium]'])
			}),
		))
})
