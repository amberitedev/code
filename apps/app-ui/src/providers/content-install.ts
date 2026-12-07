import {
	type CreatePackLocation,
	type InstallCreateInstanceRequest,
	localInstalls,
} from '@amberite/contracts/app'
import {
	cache,
	instanceContent,
	instances,
	tags,
	type CacheBehaviour,
	type ContentFile,
	type ContentType,
	type GameInstance,
	type GameVersionTag,
	type InstallJobSnapshot,
	type InstallProjectWithDependenciesRequest,
	type InstanceInstallCandidate,
	type InstanceInstallTarget,
	type InstancePayload,
	type ModrinthOrganization,
	type ModrinthProject,
	type ModrinthTeamMember,
	type ModrinthVersion,
	type ProjectType,
	type ResolveContentPlan,
} from '@amberite/contracts/engine'
import type { ModLoader, ReleaseChannel } from '@amberite/contracts/protocol'
import { Local } from '@amberite/client-runtime/local'
import { defineMessage } from '@amberite/effect-ui/composables/i18n'
import { vintlAtom } from '@amberite/effect-ui/providers/i18n'
import { makeQuestion } from '@amberite/effect-ui/providers/question'
import { ApiCallError } from '@amberite/shared/errors'
import { Context, Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, Router, UiAtom, UiSchema } from 'effect/ui'

import { appSettingsAtom } from '../composables/use-app-settings.ts'
import { trackEvent } from '../helpers/analytics.ts'
import { wait_for_install_job } from '../helpers/install.ts'
import { AppRoute } from '../routes.ts'
import { useAppEvent } from '../composables/use-app-event.ts'
import { handleError } from './app-notifications.ts'

// ---------------------------------------------------------------------------
// What the install modals and the content tab read
// ---------------------------------------------------------------------------

/** An instance row of the content install modal. */
export interface ContentInstallInstance {
	readonly id: string
	readonly name: string
	readonly iconUrl: string | null
	readonly installed: boolean
	readonly compatible: boolean
	readonly installing: boolean
}

/** A project's owner in the modal's header. `external` links open in the browser. */
export interface ContentInstallProjectOwner {
	readonly name: string
	readonly iconUrl: string | undefined
	readonly circle: boolean
	readonly link: string
	readonly external: boolean
}

export interface ContentInstallProjectInfo {
	readonly title: string
	readonly iconUrl: string | null
	readonly link: string
	readonly owner?: ContentInstallProjectOwner
}

/** A row the content tab shows while its project installs: a `ContentItem` with `installing`. */
export interface InstallingContentItem {
	readonly id: string
	readonly file_name: string
	readonly project: {
		readonly id: string
		readonly slug: string
		readonly title: string
		readonly icon_url: string | undefined
	}
	readonly version:
		| { readonly id: string; readonly version_number: string; readonly file_name: string }
		| undefined
	readonly owner?: {
		readonly id: string
		readonly name: string
		readonly avatar_url: string | null
		readonly type: 'organization' | 'user'
	}
	readonly project_type: string
	readonly has_update: false
	readonly update_version_id: null
	readonly enabled: true
	readonly installing: true
}

/** The incompatibility warning (`ContentUpdaterModal` in `incompatibility-warning` mode). */
export interface IncompatibilityWarning {
	readonly open: boolean
	/** Counts each `show`, so the modal resets as `show(initialVersionId)` did. */
	readonly shown: number
	readonly initialVersionId: string | null
	readonly versions: ReadonlyArray<ModrinthVersion>
	readonly currentGameVersion: string
	readonly currentLoader: string
	readonly projectType: string | undefined
	readonly projectIconUrl: string | undefined
	readonly projectName: string | undefined
	readonly message: string | undefined
	readonly installing: boolean
}

export interface ContentInstallState {
	/** The content install modal. `shown` counts each `show`, which reset the modal's fields. */
	readonly modal: { readonly open: boolean; readonly shown: number }
	readonly instances: ReadonlyArray<ContentInstallInstance>
	readonly compatibleLoaders: ReadonlyArray<string>
	readonly gameVersions: ReadonlyArray<string>
	readonly releaseGameVersions: ReadonlySet<string>
	readonly loading: boolean
	readonly defaultTab: 'existing' | 'new'
	readonly preferredLoader: string | null
	readonly preferredGameVersion: string | null
	readonly projectInfo: ContentInstallProjectInfo | null
	readonly incompatibilityWarning: IncompatibilityWarning
	/** Placeholder rows per instance, until their install finishes or fails. */
	readonly installingItems: ReadonlyMap<string, ReadonlyArray<InstallingContentItem>>
	/** Counts each finished or failed install per instance, for the content tab to refetch. */
	readonly installRevisionByInstance: ReadonlyMap<string, number>
	readonly installFailureRevisionByInstance: ReadonlyMap<string, number>
}

export const initialContentInstallState: ContentInstallState = {
	modal: { open: false, shown: 0 },
	instances: [],
	compatibleLoaders: [],
	gameVersions: [],
	releaseGameVersions: new Set(),
	loading: false,
	defaultTab: 'existing',
	preferredLoader: null,
	preferredGameVersion: null,
	projectInfo: null,
	incompatibilityWarning: {
		open: false,
		shown: 0,
		initialVersionId: null,
		versions: [],
		currentGameVersion: '',
		currentLoader: '',
		projectType: undefined,
		projectIconUrl: undefined,
		projectName: undefined,
		message: undefined,
		installing: false,
	},
	installingItems: new Map(),
	installRevisionByInstance: new Map(),
	installFailureRevisionByInstance: new Map(),
}

export const contentInstallAtom = Atom.make(initialContentInstallState).pipe(Atom.keepAlive)

/**
 * The install flow's state: `injectContentInstall()`'s refs. The root's modals and the content tab
 * list it in `reads`; only the flow writes it.
 */
export const ContentInstallKey = UiAtom.share(contentInstallAtom, { name: 'ContentInstall' })

export type ModpackDuplicateAnswer = 'create-anyway' | 'go-to-instance' | 'dismissed'

/**
 * "This modpack is already installed": the content install flow's `ModpackAlreadyInstalledModal`.
 * The modal reads `Key`, shows while it is `Asking` (`request` is the existing instance), and
 * answers with what was clicked.
 */
export const contentInstallModpackDuplicate = makeQuestion<
	{ readonly instanceName: string; readonly instanceId: string },
	ModpackDuplicateAnswer
>('ContentInstallModpackDuplicate', 'dismissed')

// ---------------------------------------------------------------------------
// What the flow calls outside itself
// ---------------------------------------------------------------------------

/** The parts of a project the flow reads. */
export type ProjectSummary = Pick<
	ModrinthProject,
	| 'id'
	| 'slug'
	| 'title'
	| 'project_type'
	| 'versions'
	| 'icon_url'
	| 'raw_icon_url'
	| 'organization'
	| 'team'
>

/** The parts of an instance the flow reads. */
export type InstanceSummary = Pick<
	GameInstance,
	'id' | 'name' | 'game_version' | 'loader' | 'update_channel' | 'link'
>

type InstallJob = Pick<InstallJobSnapshot, 'job_id' | 'instance_id' | 'target'>

/**
 * What the install flow does outside itself, one entry per old helper it called, so a test gives
 * it a fake. `ContentInstallIOLive` calls the App.
 */
export interface ContentInstallIOShape {
	readonly getProject: (
		id: string,
		cache: CacheBehaviour,
	) => Effect.Effect<ProjectSummary | null, ApiCallError>
	readonly getProjects: (
		ids: ReadonlyArray<string>,
		cache: CacheBehaviour,
	) => Effect.Effect<ReadonlyArray<ProjectSummary>, ApiCallError>
	readonly getVersions: (
		ids: ReadonlyArray<string>,
		cache?: CacheBehaviour,
	) => Effect.Effect<ReadonlyArray<ModrinthVersion>, ApiCallError>
	readonly getOrganization: (
		id: string,
	) => Effect.Effect<
		Pick<ModrinthOrganization, 'id' | 'slug' | 'name' | 'icon_url'> | null,
		ApiCallError
	>
	readonly getTeam: (
		id: string,
	) => Effect.Effect<
		ReadonlyArray<Pick<ModrinthTeamMember, 'user' | 'is_owner'>> | null,
		ApiCallError
	>
	readonly getGameVersions: Effect.Effect<
		ReadonlyArray<Pick<GameVersionTag, 'version' | 'version_type'>>,
		ApiCallError
	>
	readonly listInstances: Effect.Effect<ReadonlyArray<InstanceSummary>, ApiCallError>
	readonly getInstance: (id: string) => Effect.Effect<InstanceSummary | null, ApiCallError>
	readonly getInstanceProjects: (
		id: string,
	) => Effect.Effect<Readonly<Record<string, Pick<ContentFile, 'metadata'>>>, ApiCallError>
	readonly getInstallCandidates: (
		projectId: string,
		projectType: string,
		targets: ReadonlyArray<InstanceInstallTarget>,
	) => Effect.Effect<ReadonlyArray<InstanceInstallCandidate>, ApiCallError>
	readonly installWithDependencies: (
		instanceId: string,
		request: InstallProjectWithDependenciesRequest,
	) => Effect.Effect<ResolveContentPlan, ApiCallError>
	readonly addProjectFromVersion: (
		instanceId: string,
		versionId: string,
	) => Effect.Effect<string, ApiCallError>
	readonly removeProject: (instanceId: string, path: string) => Effect.Effect<void, ApiCallError>
	readonly createInstance: (
		request: InstallCreateInstanceRequest,
	) => Effect.Effect<InstallJob, ApiCallError>
	readonly createModpackInstance: (
		location: CreatePackLocation,
	) => Effect.Effect<InstallJob, ApiCallError>
	/** Waits for the job to end; fails unless it succeeded. */
	readonly waitForInstallJob: (jobId: string) => Effect.Effect<void, unknown>
	readonly instanceIconUrl: (iconPath: string | null) => string | null
	readonly skipNonEssentialWarnings: Effect.Effect<boolean>
	readonly openInstance: (instanceId: string) => Effect.Effect<void>
	readonly handleError: (error: unknown) => Effect.Effect<void>
	readonly trackEvent: (...event: Parameters<typeof trackEvent>) => Effect.Effect<void>
}

export class ContentInstallIO extends Context.Service<ContentInstallIO, ContentInstallIOShape>()(
	'app/ContentInstallIO',
) {}

// ---------------------------------------------------------------------------
// Version and loader picking
// ---------------------------------------------------------------------------

const LOADER_ORDER = ['vanilla', 'fabric', 'quilt', 'neoforge', 'forge']
const SUPPORTED_LOADERS: ReadonlySet<string> = new Set([
	'vanilla',
	'forge',
	'fabric',
	'quilt',
	'neoforge',
])
const VANILLA_COMPATIBLE_LOADERS: ReadonlySet<string> = new Set(['minecraft', 'datapack'])
const RESOLVABLE_PROJECT_TYPES: ReadonlySet<string> = new Set<ContentType>([
	'mod',
	'plugin',
	'datapack',
	'resourcepack',
	'shader',
	'modpack',
])

const noCompatibleVersionsMessage = defineMessage({
	id: 'app.content-install.no-compatible-versions',
	defaultMessage:
		'No available versions match {compatibilityLabel}. Select a version to install anyway. Dependencies will not be installed automatically.',
})

const isContentType = (type: string): type is ContentType => RESOLVABLE_PROJECT_TYPES.has(type)

export const resolveContentType = (projectType: string | undefined): ContentType =>
	projectType && isContentType(projectType) ? projectType : 'mod'

type InstanceTarget = Pick<GameInstance, 'game_version' | 'loader'>

export const isVersionCompatible = (
	version: ModrinthVersion,
	project: Pick<ModrinthProject, 'project_type'>,
	instance: InstanceTarget,
) =>
	version.game_versions.includes(instance.game_version) &&
	(project.project_type === 'mod'
		? version.loaders.includes(instance.loader) || version.loaders.includes('datapack')
		: true)

const CHANNEL_FALLBACKS: { readonly [C in ReleaseChannel]: ReadonlyArray<ReadonlyArray<string>> } =
	{
		release: [['release'], ['beta'], ['alpha']],
		beta: [['release', 'beta'], ['alpha']],
		alpha: [['release', 'beta', 'alpha']],
	}

const normalizeChannel = (type: string) => (type === 'alpha' || type === 'beta' ? type : 'release')

const byNewest = (a: ModrinthVersion, b: ModrinthVersion) =>
	Date.parse(b.date_published) - Date.parse(a.date_published)

// PORT: packages/ui/src/layouts/shared/content-tab/utils/update-channels.ts `newestVersionForChannel`
const newestVersionForChannel = (
	versions: ReadonlyArray<ModrinthVersion>,
	channel: ReleaseChannel,
) => {
	const sorted = versions.toSorted(byNewest)
	for (const types of CHANNEL_FALLBACKS[channel]) {
		const version = sorted.find((v) => types.includes(normalizeChannel(v.version_type)))
		if (version) return version
	}
	return undefined
}

// PORT: packages/ui/src/layouts/shared/browse-tab/composables/install-logic.ts
// `getLatestMatchingInstallVersion`, which also matches loader aliases.
const latestMatchingVersion = (
	versions: ReadonlyArray<ModrinthVersion>,
	gameVersion: string | undefined,
	loader: string | undefined,
) =>
	newestVersionForChannel(
		versions.filter(
			(v) =>
				(!gameVersion || v.game_versions.includes(gameVersion)) &&
				(!loader || v.loaders.includes(loader)),
		),
		'alpha',
	)

/** The newest version on the instance's channel that matches it exactly, else a compatible one. */
export const findPreferredVersion = (
	versions: ReadonlyArray<ModrinthVersion>,
	project: Pick<ModrinthProject, 'project_type'>,
	instance: InstanceTarget & { readonly update_channel?: ReleaseChannel | null },
) => {
	const channel = instance.update_channel ?? 'release'
	return (
		newestVersionForChannel(
			versions.filter(
				(v) =>
					v.game_versions.includes(instance.game_version) &&
					(project.project_type === 'mod' ? v.loaders.includes(instance.loader) : true),
			),
			channel,
		) ??
		newestVersionForChannel(
			versions.filter((v) => isVersionCompatible(v, project, instance)),
			channel,
		)
	)
}

export const sortLoaders = (loaders: ReadonlyArray<string>) =>
	loaders.toSorted((a, b) => {
		const aIdx = LOADER_ORDER.indexOf(a)
		const bIdx = LOADER_ORDER.indexOf(b)
		if (aIdx === -1 && bIdx === -1) return a.localeCompare(b)
		if (aIdx === -1) return 1
		if (bIdx === -1) return -1
		return aIdx - bIdx
	})

/** Each game version and loader pair the versions cover, once. */
export const installTargets = (versions: ReadonlyArray<ModrinthVersion>) => {
	const targets: InstanceInstallTarget[] = []
	const seen = new Set<string>()
	for (const version of versions) {
		for (const game_version of version.game_versions) {
			for (const loader of version.loaders) {
				const key = `${game_version}\0${loader}`
				if (seen.has(key)) continue
				seen.add(key)
				targets.push({ game_version, loader })
			}
		}
	}
	return targets
}

const resolvedProjectIds = (plan: ResolveContentPlan) => [
	plan.primary.project_id,
	...plan.dependencies.map((dependency) => dependency.project_id),
]

const installingFileName = (projectId: string) => `__installing_${projectId}`

const bumped = (counts: ReadonlyMap<string, number>, instanceId: string) =>
	new Map(counts).set(instanceId, (counts.get(instanceId) ?? 0) + 1)

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

/** What `install` reports, in order: the old `createInstanceCallback` and `callback`. */
export const InstallResult = UiSchema.TaggedEnum({
	CreatedInstance: { instanceId: Schema.String },
	Settled: {
		versionId: Schema.optional(Schema.String),
		installedProjectIds: Schema.optional(Schema.Array(Schema.String)),
	},
})
export type InstallResult = typeof InstallResult.Type

export interface InstallHints {
	readonly preferredLoader?: string | undefined
	readonly preferredGameVersion?: string | undefined
	readonly showProjectInfo?: boolean | undefined
}

export interface InstallRequest {
	readonly projectId: string
	readonly versionId?: string | null | undefined
	readonly instanceId?: string | null | undefined
	readonly source?: string | undefined
	readonly hints?: InstallHints | undefined
}

export interface CreateAndInstallRequest {
	readonly name: string
	readonly iconPath: string | null
	readonly iconPreviewUrl: string | null
	readonly loader: string
	readonly gameVersion: string
}

/** The project the creation modal installs into a new instance, from `prepareNewInstance`. */
export interface PreparedProjectInstall {
	readonly projectInfo: ContentInstallProjectInfo | null
	readonly compatibleLoaders: ReadonlyArray<string>
	readonly gameVersions: ReadonlyArray<string>
	readonly releaseGameVersions: ReadonlySet<string>
}

type Callback = (versionId?: string, installedProjectIds?: ReadonlyArray<string>) => void

/** Who hears back from one `install`: `end` says no more calls will come. */
export interface InstallListener {
	readonly callback: Callback
	readonly createdInstance: (instanceId: string) => void
	readonly end: () => void
}

const silent: InstallListener = { callback: () => {}, createdInstance: () => {}, end: () => {} }

type ProjectDisplay = Pick<ProjectSummary, 'id' | 'title'> &
	Partial<Pick<ProjectSummary, 'slug' | 'icon_url' | 'project_type' | 'organization' | 'team'>>

/**
 * The install flow, the old `createContentInstall`. Long-lived work (owner lookups for placeholder
 * rows, the instance event listener) runs in the Scope it is built in.
 */
export const makeContentInstall = Effect.fnUntraced(function* (io: ContentInstallIOShape) {
	const registry = yield* AtomRegistry.AtomRegistry
	const scope = yield* Effect.scope
	const askModpackDuplicate = yield* contentInstallModpackDuplicate.asker

	const state = () => registry.get(contentInstallAtom)
	const update = (f: (current: ContentInstallState) => ContentInstallState) =>
		Effect.sync(() => registry.update(contentInstallAtom, f))
	const background = <A, E>(effect: Effect.Effect<A, E>) =>
		Effect.asVoid(Effect.forkIn(Effect.ignore(effect), scope))

	const setInstanceRow = (id: string, patch: Partial<ContentInstallInstance>) =>
		update((s) => ({
			...s,
			instances: s.instances.map((row) => (row.id === id ? { ...row, ...patch } : row)),
		}))

	const markContentChanged = (instanceId: string) =>
		update((s) => ({
			...s,
			installRevisionByInstance: bumped(s.installRevisionByInstance, instanceId),
		}))

	const markInstallFailed = (instanceId: string) =>
		update((s) => ({
			...s,
			installFailureRevisionByInstance: bumped(s.installFailureRevisionByInstance, instanceId),
		}))

	// Placeholder rows ---------------------------------------------------------

	const updateInstallingItem = (
		instanceId: string,
		fileName: string,
		patch: Partial<InstallingContentItem>,
	) =>
		update((s) => {
			const items = s.installingItems.get(instanceId)
			if (!items?.some((item) => item.file_name === fileName)) return s
			return {
				...s,
				installingItems: new Map(s.installingItems).set(
					instanceId,
					items.map((item) => (item.file_name === fileName ? { ...item, ...patch } : item)),
				),
			}
		})

	const addInstallingItem = (
		instanceId: string,
		project: ProjectDisplay,
		version: ModrinthVersion | undefined,
	) =>
		Effect.gen(function* () {
			const primaryFile = version?.files.find((file) => file.primary) ?? version?.files[0]
			const fileName = installingFileName(project.id)
			const placeholder: InstallingContentItem = {
				id: fileName,
				file_name: fileName,
				project: {
					id: project.id,
					slug: project.slug ?? '',
					title: project.title,
					icon_url: project.icon_url ?? undefined,
				},
				version: version
					? {
							id: version.id,
							version_number: version.version_number,
							file_name: primaryFile?.filename ?? '',
						}
					: undefined,
				project_type: project.project_type ?? 'mod',
				has_update: false,
				update_version_id: null,
				enabled: true,
				installing: true,
			}
			const items = state().installingItems.get(instanceId) ?? []
			if (items.some((item) => item.file_name === fileName)) return
			yield* update((s) => ({
				...s,
				installingItems: new Map(s.installingItems).set(instanceId, [
					...(s.installingItems.get(instanceId) ?? []),
					placeholder,
				]),
			}))

			if (project.organization) {
				yield* background(
					Effect.flatMap(io.getOrganization(project.organization), (org) =>
						org
							? updateInstallingItem(instanceId, fileName, {
									owner: {
										id: org.id,
										name: org.name,
										avatar_url: org.icon_url,
										type: 'organization',
									},
								})
							: Effect.void,
					),
				)
			} else if (project.team) {
				yield* background(
					Effect.flatMap(io.getTeam(project.team), (members) => {
						const owner = members?.find((member) => member.is_owner)
						return owner
							? updateInstallingItem(instanceId, fileName, {
									owner: {
										id: owner.user.id,
										name: owner.user.username,
										avatar_url: owner.user.avatar_url,
										type: 'user',
									},
								})
							: Effect.void
					}),
				)
			}
		})

	const removeInstallingItems = (instanceId: string, projectIds: ReadonlyArray<string>) =>
		update((s) => {
			const items = s.installingItems.get(instanceId)
			if (!items) return s
			const remove = new Set(projectIds.map(installingFileName))
			const kept = items.filter((item) => !remove.has(item.file_name))
			const installingItems = new Map(s.installingItems)
			if (kept.length > 0) installingItems.set(instanceId, kept)
			else installingItems.delete(instanceId)
			return { ...s, installingItems }
		})

	// Waiting for the background install -----------------------------------------

	const installKey = (instanceId: string, projectId: string) => `${instanceId}\0${projectId}`
	const waiters = new Map<string, Deferred.Deferred<boolean>>()
	/** How many installs of each instance and primary project have finished or failed. */
	const finishedCounts = new Map<string, number>()
	const finishedInstalls = (instanceId: string, projectId: string) =>
		finishedCounts.get(installKey(instanceId, projectId)) ?? 0

	/**
	 * Waits for the background install `installWithDependencies` starts. Taken before the call, so
	 * a fast finish is not missed. A second wait on the same install answers the first `false`.
	 */
	const waitForContentInstall = (instanceId: string, projectId: string) => {
		const key = installKey(instanceId, projectId)
		const previous = waiters.get(key)
		if (previous) Deferred.doneUnsafe(previous, Effect.succeed(false))
		const waiter = Deferred.makeUnsafe<boolean>()
		waiters.set(key, waiter)
		return {
			result: Deferred.await(waiter),
			cancel: Effect.sync(() => {
				if (waiters.get(key) === waiter) waiters.delete(key)
			}),
		}
	}

	const settleContentInstall = (
		instanceId: string,
		projectIds: ReadonlyArray<string>,
		succeeded: boolean,
	) => {
		const primary = projectIds[0]
		if (!primary) return
		const key = installKey(instanceId, primary)
		const waiter = waiters.get(key)
		if (!waiter) return
		waiters.delete(key)
		Deferred.doneUnsafe(waiter, Effect.succeed(succeeded))
	}

	const countFinishedInstall = (instanceId: string, projectIds: ReadonlyArray<string>) => {
		const primary = projectIds[0]
		if (!primary) return
		const key = installKey(instanceId, primary)
		finishedCounts.set(key, (finishedCounts.get(key) ?? 0) + 1)
	}

	/** The App's word on a background install: what the old `appEvents.on('instance')` did. */
	const handleInstanceEvent = (event: InstancePayload) =>
		Effect.gen(function* () {
			if (event.event === 'content_install_finished') {
				countFinishedInstall(event.instance_id, event.project_ids)
				yield* markContentChanged(event.instance_id)
				yield* removeInstallingItems(event.instance_id, event.project_ids)
				settleContentInstall(event.instance_id, event.project_ids, true)
			} else if (event.event === 'content_install_failed') {
				countFinishedInstall(event.instance_id, event.project_ids)
				yield* removeInstallingItems(event.instance_id, event.project_ids)
				yield* markInstallFailed(event.instance_id)
				yield* markContentChanged(event.instance_id)
				yield* io.handleError(event.message)
				settleContentInstall(event.instance_id, event.project_ids, false)
			}
		})

	/**
	 * Shows the plan's dependencies as installing. `finishedBefore` is `finishedInstalls` of the
	 * install from before it started: an install of cached files can finish, and clear its
	 * placeholders, before the plan's details arrive, and placeholders added after that never clear.
	 */
	const addInstallingItemsForPlan = (
		instanceId: string,
		plan: ResolveContentPlan,
		primaryProject: ProjectSummary,
		primaryVersion: ModrinthVersion,
		finishedBefore: number,
	) =>
		Effect.gen(function* () {
			const entries = [plan.primary, ...plan.dependencies]
			const projectIds = [...new Set(entries.map((entry) => entry.project_id))]
			const versionIds = [...new Set(entries.map((entry) => entry.version_id))]
			const [projects, versions] = yield* Effect.all(
				[
					Effect.orElseSucceed(io.getProjects(projectIds, 'bypass'), () => []),
					Effect.orElseSucceed(io.getVersions(versionIds, 'bypass'), () => []),
				],
				{ concurrency: 'unbounded' },
			)
			if (finishedInstalls(instanceId, primaryProject.id) !== finishedBefore) return

			const projectMap = new Map<string, ProjectSummary>([[primaryProject.id, primaryProject]])
			const versionMap = new Map<string, ModrinthVersion>([[primaryVersion.id, primaryVersion]])
			for (const project of projects) projectMap.set(project.id, project)
			for (const version of versions) versionMap.set(version.id, version)

			for (const entry of entries) {
				const project = projectMap.get(entry.project_id)
				yield* addInstallingItem(
					instanceId,
					{
						id: entry.project_id,
						slug: project?.slug ?? entry.project_id,
						title: project?.title ?? entry.project_id,
						icon_url: project?.icon_url ?? null,
						project_type: project?.project_type ?? primaryProject.project_type,
						organization: project?.organization ?? null,
						...(project ? { team: project.team } : {}),
					},
					versionMap.get(entry.version_id),
				)
			}
		})

	/**
	 * Installs `version` and its dependencies into an instance and waits for the App to finish.
	 * Answers the installed project ids, or `undefined` when the install failed in the background.
	 * A failed call clears its placeholders and fails.
	 */
	const installWithDependencies = (
		instanceId: string,
		project: ProjectSummary,
		version: ModrinthVersion,
	) =>
		Effect.gen(function* () {
			let planned = [project.id]
			yield* addInstallingItem(instanceId, project, version)
			const finishedBefore = finishedInstalls(instanceId, project.id)
			const waiter = waitForContentInstall(instanceId, project.id)
			return yield* Effect.gen(function* () {
				const plan = yield* io.installWithDependencies(instanceId, {
					project_id: project.id,
					version_id: version.id,
					content_type: resolveContentType(project.project_type),
				})
				planned = resolvedProjectIds(plan)
				yield* addInstallingItemsForPlan(instanceId, plan, project, version, finishedBefore)
				return (yield* waiter.result) ? planned : undefined
			}).pipe(
				Effect.onError(() =>
					Effect.andThen(
						waiter.cancel,
						Effect.andThen(
							removeInstallingItems(instanceId, planned),
							markInstallFailed(instanceId),
						),
					),
				),
			)
		})

	// The flow's modals ----------------------------------------------------------

	let current: {
		readonly project: ProjectSummary
		readonly versions: ReadonlyArray<ModrinthVersion>
		readonly instances: ReadonlyMap<string, InstanceInstallCandidate>
	} | null = null
	let currentListener: InstallListener = silent
	let warning: {
		readonly instance: InstanceTarget & Pick<GameInstance, 'id'>
		readonly project: ProjectSummary
		readonly listener: InstallListener
		installed: boolean
	} | null = null

	/** The modal's flow now reports to `listener`; the one before hears no more. */
	const listenTo = (listener: InstallListener) => {
		const previous = currentListener
		currentListener = listener
		previous.end()
	}

	const showModInstallModal = (
		project: ProjectSummary,
		versions: ReadonlyArray<ModrinthVersion>,
		listener: InstallListener,
		hints: InstallHints & { readonly showModal?: boolean } = {},
	) =>
		Effect.gen(function* () {
			current = { project, versions, instances: new Map() }
			listenTo(listener)

			const loaderSet = new Set<string>()
			const gameVersionSet = new Set<string>()
			for (const version of versions) {
				for (const loader of version.loaders) loaderSet.add(loader)
				for (const gameVersion of version.game_versions) gameVersionSet.add(gameVersion)
			}
			const loaders = new Set<string>()
			for (const loader of loaderSet) {
				if (SUPPORTED_LOADERS.has(loader)) loaders.add(loader)
				else if (VANILLA_COMPATIBLE_LOADERS.has(loader)) loaders.add('vanilla')
			}
			const showModal = hints.showModal !== false

			yield* update((s) => ({
				...s,
				instances: [],
				loading: true,
				defaultTab: 'existing',
				projectInfo: hints.showProjectInfo
					? {
							title: project.title,
							iconUrl: project.icon_url,
							link: `/project/${project.slug ?? project.id}`,
						}
					: null,
				compatibleLoaders: sortLoaders([...loaders]),
				gameVersions: [...gameVersionSet],
				releaseGameVersions: new Set(gameVersionSet),
				preferredLoader:
					hints.preferredLoader && loaderSet.has(hints.preferredLoader)
						? hints.preferredLoader
						: null,
				preferredGameVersion:
					hints.preferredGameVersion && gameVersionSet.has(hints.preferredGameVersion)
						? hints.preferredGameVersion
						: null,
				modal: showModal ? { open: true, shown: s.modal.shown + 1 } : s.modal,
			}))

			const projectInfo = yield* Effect.forkChild(
				hints.showProjectInfo ? Effect.ignore(loadProjectOwner(project)) : Effect.void,
			)
			if (showModal) {
				yield* io.trackEvent('ProjectInstallStart', { source: 'ProjectInstallModal' })
			}

			const gameVersionMetadata = yield* Effect.forkChild(
				Effect.ignore(
					Effect.flatMap(io.getGameVersions, (all) => {
						const releases = new Set<string>()
						const ordered: string[] = []
						for (const tag of all) {
							if (!gameVersionSet.has(tag.version)) continue
							ordered.push(tag.version)
							if (tag.version_type === 'release') releases.add(tag.version)
						}
						return update((s) => ({ ...s, gameVersions: ordered, releaseGameVersions: releases }))
					}),
				),
			)

			yield* io
				.getInstallCandidates(project.id, project.project_type, installTargets(versions))
				.pipe(
					Effect.flatMap((candidates) => {
						current = {
							project,
							versions,
							instances: new Map(candidates.map((instance) => [instance.id, instance])),
						}
						const rows = candidates.map((instance): ContentInstallInstance => ({
							id: instance.id,
							name: instance.name,
							iconUrl: io.instanceIconUrl(instance.icon_path),
							installed: instance.installed,
							compatible: instance.compatible,
							installing: false,
						}))
						return update((s) => ({
							...s,
							instances: rows,
							defaultTab: rows.some((row) => row.compatible && !row.installed)
								? s.defaultTab
								: 'new',
						}))
					}),
					Effect.catch(io.handleError),
					Effect.ensuring(update((s) => ({ ...s, loading: false }))),
				)
			yield* Fiber.join(gameVersionMetadata)
			yield* Fiber.join(projectInfo)
		})

	/** Adds the project's owner to `projectInfo` once it is known. */
	const loadProjectOwner = (project: ProjectSummary) => {
		const setOwner = (owner: ContentInstallProjectOwner) =>
			update((s) => (s.projectInfo ? { ...s, projectInfo: { ...s.projectInfo, owner } } : s))
		if (project.organization) {
			return Effect.flatMap(io.getOrganization(project.organization), (org) =>
				org
					? setOwner({
							name: org.name,
							iconUrl: org.icon_url ?? undefined,
							circle: false,
							link: `https://modrinth.com/organization/${org.slug ?? org.id}`,
							external: true,
						})
					: Effect.void,
			)
		}
		if (project.team) {
			return Effect.flatMap(io.getTeam(project.team), (members) => {
				const owner = members?.find((member) => member.is_owner)
				return owner
					? setOwner({
							name: owner.user.username,
							iconUrl: owner.user.avatar_url ?? undefined,
							circle: true,
							link: `/user/${encodeURIComponent(owner.user.username)}`,
							external: false,
						})
					: Effect.void
			})
		}
		return Effect.void
	}

	const showIncompatibilityWarning = (
		instance: InstanceTarget & Pick<GameInstance, 'id'>,
		project: ProjectSummary,
		versions: ReadonlyArray<ModrinthVersion>,
		version: ModrinthVersion,
		listener: InstallListener,
	) =>
		Effect.gen(function* () {
			warning?.listener.end()
			warning = { instance, project, listener, installed: false }
			const compatibilityLabel =
				project.project_type === 'resourcepack' || project.project_type === 'datapack'
					? instance.game_version
					: `${instance.loader} ${instance.game_version}`.trim()
			const message = registry
				.get(vintlAtom)
				.formatMessage(noCompatibleVersionsMessage, { compatibilityLabel })
			yield* update((s) => ({
				...s,
				incompatibilityWarning: {
					open: true,
					shown: s.incompatibilityWarning.shown + 1,
					initialVersionId: version.id,
					versions,
					currentGameVersion: instance.game_version,
					currentLoader: instance.loader,
					projectType: project.project_type,
					projectIconUrl: project.icon_url ?? undefined,
					projectName: project.title,
					message,
					installing: false,
				},
			}))
			yield* io.trackEvent('ProjectInstallStart', { source: 'ProjectIncompatibilityWarningModal' })
		})

	const setWarningInstalling = (installing: boolean) =>
		update((s) => ({ ...s, incompatibilityWarning: { ...s.incompatibilityWarning, installing } }))

	const sortedVersions = (ids: ReadonlyArray<string>, cache?: CacheBehaviour) =>
		Effect.map(io.getVersions(ids, cache), (versions) => versions.toSorted(byNewest))

	const createModpackInstance = (
		project: ProjectSummary,
		version: string,
		source: string,
		listener: InstallListener,
	) =>
		Effect.gen(function* () {
			const job = yield* io.createModpackInstance({
				type: 'fromVersionId',
				project_id: project.id,
				version_id: version,
				title: project.title,
				icon_url: project.raw_icon_url,
			})
			const instanceId = job.instance_id ?? job.target.instance_id
			if (instanceId) listener.createdInstance(instanceId)
			yield* io.trackEvent('PackInstall', {
				id: project.id,
				version_id: version,
				title: project.title,
				source,
			})
			listener.callback(version)
		})

	// What callers and the root's modals run -------------------------------------

	/**
	 * Installs a project: a modpack as a new instance, into `instanceId` when given (with the
	 * incompatibility warning when no version fits), else through the content install modal.
	 * `listener` hears back as the old callbacks did.
	 */
	const install = (request: InstallRequest, listener: InstallListener) =>
		Effect.gen(function* () {
			const { projectId, versionId, instanceId, source = 'unknown', hints } = request
			const project = yield* io.getProject(projectId, 'must_revalidate')
			if (!project) {
				listener.end()
				return yield* io.handleError(`Project not found: '${projectId}'`)
			}

			if (project.project_type === 'modpack') {
				let version = versionId ?? null
				if (!version && (hints?.preferredGameVersion || hints?.preferredLoader)) {
					const versions = yield* io.getVersions(project.versions, 'must_revalidate')
					version =
						latestMatchingVersion(versions, hints.preferredGameVersion, hints.preferredLoader)
							?.id ?? null
				}
				version ??= project.versions.at(-1) ?? null
				if (!version) {
					listener.end()
					return yield* io.handleError(`No version found for '${projectId}'`)
				}
				const packs = yield* io.listInstances
				const existing = packs.find(
					(pack) => pack.link && 'project_id' in pack.link && pack.link.project_id === project.id,
				)
				if (existing && !(yield* io.skipNonEssentialWarnings)) {
					const answer = yield* askModpackDuplicate({
						instanceName: existing.name,
						instanceId: existing.id,
					})
					if (answer === 'create-anyway') {
						yield* createModpackInstance(project, version, source, listener)
					} else if (answer === 'go-to-instance') {
						yield* io.openInstance(existing.id)
					}
					return listener.end()
				}
				yield* createModpackInstance(project, version, source, listener)
				return listener.end()
			}

			if (instanceId) {
				const [instance, instanceProjects, versions] = yield* Effect.all(
					[
						io.getInstance(instanceId),
						io.getInstanceProjects(instanceId),
						sortedVersions(project.versions, 'must_revalidate'),
					],
					{ concurrency: 'unbounded' },
				)
				if (!instance) return listener.end()

				const version =
					(versionId
						? versions.find((v) => v.id === versionId)
						: findPreferredVersion(versions, project, instance)) ?? versions[0]
				if (!version) {
					listener.end()
					return yield* io.handleError(`No version found for '${projectId}'`)
				}

				if (!isVersionCompatible(version, project, instance)) {
					return yield* showIncompatibilityWarning(instance, project, versions, version, listener)
				}

				for (const [path, file] of Object.entries(instanceProjects)) {
					if (file.metadata?.project_id === project.id) {
						yield* io.removeProject(instance.id, path)
					}
				}
				const installed = yield* installWithDependencies(instance.id, project, version).pipe(
					Effect.onError(() => Effect.sync(listener.end)),
				)
				if (!installed) {
					listener.callback()
					return listener.end()
				}
				yield* io.trackEvent('ProjectInstall', {
					loader: instance.loader,
					game_version: instance.game_version,
					id: project.id,
					project_type: project.project_type,
					version_id: version.id,
					title: project.title,
					source,
				})
				listener.callback(version.id, installed)
				return listener.end()
			}

			const all = yield* sortedVersions(project.versions)
			const versions = versionId ? all.filter((v) => v.id === versionId) : all
			yield* showModInstallModal(project, versions, listener, hints)
		})

	/** The modal's `install`: one of the listed instances. */
	const installToInstance = (instanceId: string) =>
		Effect.gen(function* () {
			const flow = current
			const target = flow?.instances.get(instanceId)
			if (!flow || !target) return yield* io.handleError('No project or instance found')
			const { project, versions } = flow

			const version = findPreferredVersion(versions, project, target)
			if (!version) {
				const first = versions[0]
				if (!first) return yield* io.handleError('No version found')
				const markInstalled: Callback = (versionId) => {
					if (versionId) registry.update(contentInstallAtom, (s) => withInstalled(s, instanceId))
					currentListener.callback(versionId, versionId ? [project.id] : undefined)
				}
				return yield* showIncompatibilityWarning(target, project, versions, first, {
					callback: markInstalled,
					createdInstance: () => {},
					end: () => {},
				})
			}

			yield* setInstanceRow(instanceId, { installing: true })
			const installed = yield* installWithDependencies(instanceId, project, version).pipe(
				Effect.catch((error) =>
					Effect.andThen(setInstanceRow(instanceId, { installing: false }), io.handleError(error)),
				),
			)
			if (installed === undefined) {
				return yield* setInstanceRow(instanceId, { installing: false })
			}
			yield* setInstanceRow(instanceId, { installed: true, installing: false })
			yield* io.trackEvent('ProjectInstall', {
				loader: target.loader,
				game_version: target.game_version,
				id: project.id,
				version_id: version.id,
				project_type: project.project_type,
				title: project.title,
				source: 'ProjectInstallModal',
			})
			currentListener.callback(version.id, installed)
		})

	/** The modal's `create-and-install`: a new instance with the project in it. */
	const createAndInstall = (data: CreateAndInstallRequest) =>
		Effect.gen(function* () {
			const flow = current
			if (!flow) return yield* io.handleError('No project found')
			const { project, versions } = flow
			const loaderCandidates =
				data.loader === 'vanilla' ? ['vanilla', 'datapack', 'minecraft'] : [data.loader]
			const version =
				versions.find(
					(v) =>
						v.game_versions.includes(data.gameVersion) &&
						loaderCandidates.some((loader) => v.loaders.includes(loader)),
				) ?? versions[0]
			if (!version) return yield* io.handleError('No version found')

			let created: string | null = null
			yield* Effect.gen(function* () {
				const job = yield* io.createInstance({
					name: data.name,
					gameVersion: data.gameVersion,
					// The modal offers only `compatibleLoaders`, which are all loaders.
					loader: data.loader as ModLoader,
					loaderVersion: 'latest',
					iconPath: data.iconPath,
				})
				const id = job.instance_id ?? job.target.instance_id
				if (!id) return
				created = id
				yield* io.waitForInstallJob(job.job_id)
				yield* addInstallingItem(id, project, version)
				const finishedBefore = finishedInstalls(id, project.id)
				const plan = yield* io.installWithDependencies(id, {
					project_id: project.id,
					version_id: version.id,
					content_type: resolveContentType(project.project_type),
				})
				yield* addInstallingItemsForPlan(id, plan, project, version, finishedBefore)
				yield* io.openInstance(id)
				yield* io.trackEvent('InstanceCreate', { source: 'ProjectInstallModal' })
				yield* io.trackEvent('ProjectInstall', {
					loader: data.loader,
					game_version: data.gameVersion,
					id: project.id,
					version_id: version.id,
					project_type: project.project_type,
					title: project.title,
					source: 'ProjectInstallModal',
				})
				currentListener.callback(version.id, resolvedProjectIds(plan))
				yield* update((s) => ({ ...s, modal: { ...s.modal, open: false } }))
			}).pipe(
				Effect.catch((error: unknown) =>
					Effect.gen(function* () {
						if (created) {
							yield* removeInstallingItems(created, [project.id])
							yield* markInstallFailed(created)
						}
						yield* io.handleError(error)
					}),
				),
			)
		})

	/** The creation modal's project: the modal's options for it, without showing the modal. */
	const prepareNewInstance = (projectId: string) =>
		Effect.gen(function* () {
			const project = yield* io.getProject(projectId, 'must_revalidate')
			if (!project || project.project_type === 'modpack') {
				return yield* Effect.fail(
					ApiCallError.of(
						0,
						'unknown',
						`Project cannot be prepared as a new instance: '${projectId}'`,
					),
				)
			}
			const versions = yield* sortedVersions(project.versions)
			yield* showModInstallModal(project, versions, silent, {
				showProjectInfo: true,
				showModal: false,
			})
			const s = state()
			return {
				projectInfo: s.projectInfo,
				compatibleLoaders: s.compatibleLoaders,
				gameVersions: s.gameVersions,
				releaseGameVersions: s.releaseGameVersions,
			} satisfies PreparedProjectInstall
		})

	/** The modal's `navigate`: closes it and opens the instance. */
	const navigateToInstance = (instanceId: string) =>
		Effect.andThen(
			update((s) => ({ ...s, modal: { ...s.modal, open: false } })),
			io.openInstance(instanceId),
		)

	/** The modal closed: the caller hears back with nothing installed. */
	const cancel = Effect.suspend(() => {
		currentListener.callback()
		return update((s) => ({ ...s, modal: { ...s.modal, open: false } }))
	})

	/** The warning's `update`: installs the picked version alone, without its dependencies. */
	const installIncompatibleVersion = (versionId: string) =>
		Effect.gen(function* () {
			const target = warning
			const version = state().incompatibilityWarning.versions.find((v) => v.id === versionId)
			if (!target || !version) return
			const { instance, project } = target

			yield* setWarningInstalling(true)
			yield* addInstallingItem(instance.id, project, version)
			const added = yield* io.addProjectFromVersion(instance.id, version.id).pipe(
				Effect.as(true),
				Effect.catch((error) =>
					Effect.gen(function* () {
						yield* io.handleError(error)
						yield* setWarningInstalling(false)
						yield* removeInstallingItems(instance.id, [project.id])
						yield* markInstallFailed(instance.id)
						return false
					}),
				),
			)
			if (!added) return

			target.installed = true
			target.listener.callback(version.id, [project.id])
			target.listener.end()
			yield* markContentChanged(instance.id)
			yield* update((s) => ({
				...s,
				incompatibilityWarning: { ...s.incompatibilityWarning, open: false, installing: false },
			}))
			yield* removeInstallingItems(instance.id, [project.id])
			yield* io.trackEvent('ProjectInstall', {
				loader: instance.loader,
				game_version: instance.game_version,
				id: project.id,
				version_id: version.id,
				project_type: project.project_type,
				title: project.title,
				source: 'ProjectIncompatibilityWarningModal',
			})
		})

	/** The warning closed: unless it installed, the caller hears back with nothing. */
	const cancelIncompatibilityWarning = Effect.suspend(() => {
		if (warning && !warning.installed) {
			warning.listener.callback()
			warning.listener.end()
		}
		if (warning) warning.installed = false
		return update((s) => ({
			...s,
			incompatibilityWarning: { ...s.incompatibilityWarning, open: false },
		}))
	})

	return {
		install,
		installToInstance,
		createAndInstall,
		prepareNewInstance,
		navigateToInstance,
		cancel,
		installIncompatibleVersion,
		cancelIncompatibilityWarning,
		handleInstanceEvent,
	}
})

const withInstalled = (s: ContentInstallState, instanceId: string): ContentInstallState => ({
	...s,
	instances: s.instances.map((row) => (row.id === instanceId ? { ...row, installed: true } : row)),
})

export type ContentInstallShape = Effect.Success<ReturnType<typeof makeContentInstall>>

/**
 * The install flow, one per window: `createContentInstall` and `provideContentInstall`. Callers
 * use its Commands; it follows the App's instance events for as long as the window lives.
 */
export class ContentInstall extends Context.Service<ContentInstall, ContentInstallShape>()(
	'app/ContentInstall',
) {
	static readonly layer = Layer.effect(
		ContentInstall,
		Effect.gen(function* () {
			const flow = yield* makeContentInstall(yield* ContentInstallIO)
			yield* useAppEvent('instance').pipe(
				Stream.runForEach(flow.handleInstanceEvent),
				Effect.forkScoped,
			)
			return ContentInstall.of(flow)
		}),
	)
}

/** The flow's calls to the App, its router and its notifications. */
export const ContentInstallIOLive = Layer.effect(
	ContentInstallIO,
	Effect.gen(function* () {
		const local = yield* Local
		const router = yield* Router.Router
		const registry = yield* AtomRegistry.AtomRegistry
		return ContentInstallIO.of({
			getProject: (id, cacheBehaviour) =>
				local.call(cache.GetCachedProject, { params: { id }, query: { cacheBehaviour } }),
			getProjects: (ids, cacheBehaviour) =>
				local.call(cache.GetCachedProjects, { body: { ids: [...ids], cacheBehaviour } }),
			getVersions: (ids, cacheBehaviour) =>
				local.call(cache.GetCachedVersions, {
					body: { ids: [...ids], ...(cacheBehaviour ? { cacheBehaviour } : {}) },
				}),
			getOrganization: (id) =>
				local.call(cache.GetCachedOrganization, { params: { id }, query: {} }),
			getTeam: (id) => local.call(cache.GetCachedTeam, { params: { id }, query: {} }),
			getGameVersions: local.call(tags.GetGameVersionTags),
			// Not helpers/instance.ts `list` and `get`: the flow reads none of the desktop fields they add.
			listInstances: local.call(instances.ListInstances),
			getInstance: (id) => local.call(instances.GetInstance, { params: { id } }),
			getInstanceProjects: (id) =>
				local.call(instanceContent.ListInstanceProjects, { params: { id }, query: {} }),
			getInstallCandidates: (projectId, projectType, targets) =>
				local.call(instanceContent.ListInstallCandidates, {
					body: {
						project_id: projectId,
						// The old helper passed the project's type through unchecked, as this does.
						project_type: projectType as ProjectType,
						targets: [...targets],
					},
				}),
			installWithDependencies: (id, request) =>
				local.call(instanceContent.InstallProjectWithDependencies, {
					params: { id },
					body: request,
				}),
			addProjectFromVersion: (id, versionId) =>
				local.call(instanceContent.AddProjectFromVersion, {
					params: { id },
					body: { version_id: versionId, reason: 'standalone' },
				}),
			removeProject: (id, path) =>
				local.call(instanceContent.RemoveProject, {
					params: { id },
					body: { project_path: path },
				}),
			createInstance: (request) => local.call(localInstalls.createInstance, { body: request }),
			createModpackInstance: (location) =>
				local.call(localInstalls.createModpackInstance, { body: { location } }),
			waitForInstallJob: (jobId) =>
				wait_for_install_job(jobId).pipe(Effect.asVoid, Effect.provideService(Local, local)),
			instanceIconUrl: (iconPath) =>
				!iconPath
					? null
					: iconPath.startsWith('http://') || iconPath.startsWith('https://')
						? iconPath
						: local.fileUrl(iconPath),
			skipNonEssentialWarnings: Effect.sync(
				() => registry.get(appSettingsAtom).skipNonEssentialWarnings,
			),
			openInstance: (id) =>
				Effect.asVoid(router.navigate(AppRoute.InstanceContent.href({ params: { id } }))),
			handleError: (error) => handleError(registry, error),
			trackEvent: (...event) => Effect.sync(() => trackEvent(...event)),
		})
	}),
)

/** The streams of `InstallProject`: each old callback call, until no more can come. */
const installStream = (
	flow: ContentInstallShape,
	request: InstallRequest,
): Stream.Stream<InstallResult, ApiCallError> =>
	Stream.callback<InstallResult, ApiCallError>((queue) => {
		let ended = false
		const listener: InstallListener = {
			callback: (versionId, installedProjectIds) => {
				if (ended) return
				Queue.offerUnsafe(
					queue,
					InstallResult.Settled({
						...(versionId === undefined ? {} : { versionId }),
						...(installedProjectIds === undefined
							? {}
							: { installedProjectIds: [...installedProjectIds] }),
					}),
				)
			},
			createdInstance: (instanceId) => {
				if (!ended) Queue.offerUnsafe(queue, InstallResult.CreatedInstance({ instanceId }))
			},
			end: () => {
				if (ended) return
				ended = true
				Queue.endUnsafe(queue)
			},
		}
		// A caller that leaves hears no more; the flow carries on without it.
		return Effect.andThen(
			Effect.addFinalizer(() => Effect.sync(() => (ended = true))),
			flow.install(request, listener),
		)
	})

const InstallHintsSchema = Schema.Struct({
	preferredLoader: Schema.optional(Schema.String),
	preferredGameVersion: Schema.optional(Schema.String),
	showProjectInfo: Schema.optional(Schema.Boolean),
})

/**
 * `injectContentInstall().install(...)`. Reports `CreatedInstance` (the old
 * `createInstanceCallback`) and `Settled` (the old `callback`) as they happen. Through the modal
 * it reports every callback until another install takes the modal, so map it, don't wait on it:
 *
 * ```ts
 * $.run(InstallProject.make({ projectId, source: 'ProjectPage' }).pipe(
 *   Command.match({ onSuccess: (result) => Msg.ReportedInstall({ result }), onFailure: ... })))
 * ```
 */
export class InstallProject extends Command.Service<InstallProject>()(
	'app/content-install/InstallProject',
	{
		args: {
			projectId: Schema.String,
			versionId: Schema.optional(Schema.NullOr(Schema.String)),
			instanceId: Schema.optional(Schema.NullOr(Schema.String)),
			source: Schema.optional(Schema.String),
			hints: Schema.optional(InstallHintsSchema),
		},
		success: InstallResult,
		error: ApiCallError,
		stream: true,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(ContentInstall, (flow) => (request) => installStream(flow, request)),
	)
}

/** The modal's `install`: installs into one of its listed instances. */
export class InstallToInstance extends Command.Service<InstallToInstance>()(
	'app/content-install/InstallToInstance',
	{ args: { instanceId: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			ContentInstall,
			(flow) =>
				({ instanceId }) =>
					flow.installToInstance(instanceId),
		),
	)
}

/** The modal's `create-and-install`, and the creation modal's project install. */
export class CreateAndInstall extends Command.Service<CreateAndInstall>()(
	'app/content-install/CreateAndInstall',
	{
		args: {
			name: Schema.String,
			iconPath: Schema.NullOr(Schema.String),
			iconPreviewUrl: Schema.NullOr(Schema.String),
			loader: Schema.String,
			gameVersion: Schema.String,
		},
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(ContentInstall, (flow) => (data) => flow.createAndInstall(data)),
	)
}

const PreparedProjectInstallSchema = Schema.declare(
	(input: unknown): input is PreparedProjectInstall => typeof input === 'object' && input !== null,
)

/** The creation modal's project: loads it into the flow and answers the modal's options. */
export class PrepareNewInstance extends Command.Service<PrepareNewInstance>()(
	'app/content-install/PrepareNewInstance',
	{
		args: { projectId: Schema.String },
		success: PreparedProjectInstallSchema,
		error: ApiCallError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			ContentInstall,
			(flow) =>
				({ projectId }) =>
					flow.prepareNewInstance(projectId),
		),
	)
}

/** The modal's `navigate`. */
export class NavigateToInstallInstance extends Command.Service<NavigateToInstallInstance>()(
	'app/content-install/NavigateToInstance',
	{ args: { instanceId: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			ContentInstall,
			(flow) =>
				({ instanceId }) =>
					flow.navigateToInstance(instanceId),
		),
	)
}

/** The modal's `cancel`, which it sends as it hides. */
export class CancelContentInstall extends Command.Service<CancelContentInstall>()(
	'app/content-install/Cancel',
) {
	static readonly layer = this.toLayer(Effect.map(ContentInstall, (flow) => () => flow.cancel))
}

/** The incompatibility warning's `update`. */
export class InstallIncompatibleVersion extends Command.Service<InstallIncompatibleVersion>()(
	'app/content-install/InstallIncompatibleVersion',
	{ args: { versionId: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			ContentInstall,
			(flow) =>
				({ versionId }) =>
					flow.installIncompatibleVersion(versionId),
		),
	)
}

/** The incompatibility warning's `cancel`, which it sends as it hides. */
export class CancelIncompatibilityWarning extends Command.Service<CancelIncompatibilityWarning>()(
	'app/content-install/CancelIncompatibilityWarning',
) {
	static readonly layer = this.toLayer(
		Effect.map(ContentInstall, (flow) => () => flow.cancelIncompatibilityWarning),
	)
}

export const ContentInstallLayers = Layer.mergeAll(
	InstallProject.layer,
	InstallToInstance.layer,
	CreateAndInstall.layer,
	PrepareNewInstance.layer,
	NavigateToInstallInstance.layer,
	CancelContentInstall.layer,
	InstallIncompatibleVersion.layer,
	CancelIncompatibilityWarning.layer,
).pipe(Layer.provideMerge(ContentInstall.layer), Layer.provide(ContentInstallIOLive))
