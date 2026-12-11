import { type ScreenshotFile, type ScreenshotGroup, screenshots } from '@amberite/contracts/app'
import {
	cache,
	installs,
	instances,
	type ModrinthProjectV3,
	type ProcessMetadata,
	processes,
	type SharedInstanceUpdatePreview as UpdatePreview,
} from '@amberite/contracts/engine'
import { Local, type LocalShape } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { get as readInstance, list as readInstances } from '../../helpers/instance.ts'
import type { GameInstance } from '../../helpers/types.ts'
import { get_instance_worlds, sortWorlds, type World } from '../../helpers/worlds.ts'

/** Every query under the old `['instances', ...]` key, for `invalidates`. */
export const InstancesTag = Query.Tag('instances')
/** Every query under the old `['screenshots', ...]` key. */
export const ScreenshotsTag = Query.Tag('screenshots')

const InstanceArgs = { instanceId: Schema.String }

export type InstanceScreenshot = ScreenshotFile & { readonly url: string }

const withUrl =
	(local: LocalShape) =>
	(screenshot: ScreenshotFile): InstanceScreenshot => ({
		...screenshot,
		url: local.fileUrl(screenshot.path, screenshot.modified_at),
	})

/** Every instance, with what the App keeps about each. */
export class ListInstances extends Query.Service<ListInstances>()('instances/ListInstances', {
	success: wire<ReadonlyArray<GameInstance>>(),
	error: ApiCallError,
	staleTime: '30 seconds',
	tags: [InstancesTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) => () => retryQuery()(Effect.provideService(readInstances(), Local, local)),
		),
	)
}

/** One instance. Fails `not_found` when the engine does not manage it. */
export class GetInstance extends Query.Service<GetInstance>()('instances/GetInstance', {
	args: InstanceArgs,
	success: wire<GameInstance>(),
	error: ApiCallError,
	staleTime: '30 seconds',
	tags: [InstancesTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(
						Effect.flatMap(
							Effect.provideService(readInstance(instanceId), Local, local),
							(instance) =>
								instance
									? Effect.succeed(instance)
									: Effect.fail(
											ApiCallError.of(404, 'not_found', `Instance ${instanceId} is not managed`),
										),
						),
					),
		),
	)
}

/** The instance's running processes. */
export class InstanceProcesses extends Query.Service<InstanceProcesses>()(
	'instances/InstanceProcesses',
	{
		args: InstanceArgs,
		success: wire<ReadonlyArray<ProcessMetadata>>(),
		error: ApiCallError,
		staleTime: 0,
		tags: [InstancesTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(
						local
							.call(processes.ListInstanceProcesses, { params: { id: instanceId } })
							.pipe(Effect.map((found) => (Array.isArray(found) ? found : []))),
					),
		),
	)
}

/** The Java major version the instance's game and loader want. */
export class InstanceRecommendedJava extends Query.Service<InstanceRecommendedJava>()(
	'instances/InstanceRecommendedJava',
	{
		// The old key held the version and loader too, so an edit to either reads it again.
		args: {
			instanceId: Schema.String,
			gameVersion: Schema.String,
			loader: Schema.String,
			loaderVersion: Schema.NullOr(Schema.String),
		},
		success: Schema.Number,
		error: ApiCallError,
		staleTime: 'Infinity',
		tags: [InstancesTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(
						local.call(instances.GetRecommendedJavaVersion, { params: { id: instanceId } }),
					),
		),
	)
}

/** The args of `InstanceRecommendedJava` for an instance. */
export const recommendedJavaArgs = (
	instance: Pick<GameInstance, 'id' | 'game_version' | 'loader' | 'loader_version'>,
) => ({
	instanceId: instance.id,
	gameVersion: instance.game_version,
	loader: instance.loader,
	loaderVersion: instance.loader_version ?? null,
})

/** What updating a shared instance to its latest version would change, for one account. */
export class SharedInstanceUpdatePreview extends Query.Service<SharedInstanceUpdatePreview>()(
	'instances/SharedInstanceUpdatePreview',
	{
		args: { instanceId: Schema.String, userId: Schema.NullOr(Schema.String) },
		success: wire<UpdatePreview | null>(),
		error: ApiCallError,
		staleTime: '30 seconds',
		tags: [InstancesTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					local.call(installs.GetSharedInstanceUpdatePreview, { params: { id: instanceId } }),
		),
	)
}

/** The Modrinth project an instance was installed from, checked against Modrinth. */
export class InstanceLinkedProject extends Query.Service<InstanceLinkedProject>()(
	'instances/InstanceLinkedProject',
	{
		args: { projectId: Schema.String },
		success: wire<ModrinthProjectV3 | null>(),
		error: ApiCallError,
		staleTime: '30 seconds',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ projectId }) =>
					retryQuery()(
						local.call(cache.GetCachedProjectV3, {
							params: { id: projectId },
							query: { cacheBehaviour: 'must_revalidate' },
						}),
					),
		),
	)
}

/** The instance's worlds and servers, most recently played first. Never fails: none is `[]`. */
export class InstanceWorlds extends Query.Service<InstanceWorlds>()('instances/InstanceWorlds', {
	args: InstanceArgs,
	success: wire<ReadonlyArray<World>>(),
	staleTime: 0,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					get_instance_worlds(instanceId).pipe(
						Effect.provideService(Local, local),
						Effect.map(sortWorlds),
						Effect.catch((error) =>
							Effect.sync(() => {
								console.error(`Error refreshing worlds for instance: ${instanceId}`, error)
								return []
							}),
						),
					),
		),
	)
}

/** Screenshots synced across instances. */
export class SyncedScreenshots extends Query.Service<SyncedScreenshots>()(
	'screenshots/SyncedScreenshots',
	{
		success: wire<ReadonlyArray<InstanceScreenshot>>(),
		error: ApiCallError,
		staleTime: 0,
		tags: [ScreenshotsTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) => () =>
				retryQuery()(
					Effect.map(local.call(screenshots.listSyncedScreenshots), (files) =>
						files.map(withUrl(local)),
					),
				),
		),
	)
}

/** One instance's screenshots. */
export class InstanceScreenshots extends Query.Service<InstanceScreenshots>()(
	'screenshots/InstanceScreenshots',
	{
		args: InstanceArgs,
		success: wire<ReadonlyArray<InstanceScreenshot>>(),
		error: ApiCallError,
		staleTime: 0,
		tags: [ScreenshotsTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					retryQuery()(
						Effect.map(
							local.call(screenshots.listInstanceScreenshots, { params: { id: instanceId } }),
							(files) => files.map(withUrl(local)),
						),
					),
		),
	)
}

/** The screenshot groups. */
export class ScreenshotGroups extends Query.Service<ScreenshotGroups>()(
	'screenshots/ScreenshotGroups',
	{
		success: wire<ReadonlyArray<ScreenshotGroup>>(),
		error: ApiCallError,
		staleTime: 0,
		tags: [ScreenshotsTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => retryQuery()(local.call(screenshots.listScreenshotGroups))),
	)
}

// PORT: localInstanceContent, the options of packages/ui's shared content provider, once it is ported.
