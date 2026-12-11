import { localSharing } from '@amberite/contracts/app'
import { sharing } from '@amberite/contracts/backend'
import {
	type CachedSharedInstanceSummary,
	cache,
	installs,
	type ModrinthUser,
	type SharedInstanceInstallPreview as InstallPreview,
} from '@amberite/contracts/engine'
import { Backend } from '@amberite/client-runtime/backend'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

import { ListHiddenInstances } from '../hidden-instances/queries.ts'
import { shared_icon_path } from '../../../helpers/instance.ts'
import type { InstanceLoader } from '../../../helpers/types.ts'
import type { UninstalledSharedInstance } from './types.ts'

/** Every query under the old `['shared-instances', 'library', ...]` key. */
export const SharedInstanceLibraryTag = Query.Tag('shared-instances/library')

export const SHARED_INSTANCE_ID_PREFIX = 'shared-instance:'

export const getUninstalledSharedInstanceId = (sharedInstanceId: string) =>
	`${SHARED_INSTANCE_ID_PREFIX}${sharedInstanceId}`

export const fromCachedSummary = (
	summary: CachedSharedInstanceSummary,
): UninstalledSharedInstance => ({
	type: 'uninstalled_shared_instance',
	id: getUninstalledSharedInstanceId(summary.shared_instance_id),
	shared_instance_id: summary.shared_instance_id,
	role: summary.role,
	manager_id: summary.manager_id,
	name: summary.name,
	...(summary.icon_url ? { icon_path: summary.icon_url } : {}),
	game_version: summary.game_version,
	loader: summary.loader,
})

export const toCachedSummary = (
	instance: UninstalledSharedInstance,
): CachedSharedInstanceSummary => ({
	shared_instance_id: instance.shared_instance_id,
	role: instance.role,
	manager_id: instance.manager_id,
	name: instance.name,
	icon_url: instance.icon_path ?? null,
	game_version: instance.game_version,
	loader: instance.loader,
})

const UserArgs = { userId: Schema.String }

/**
 * The shared instances the App last saw in the account's library, kept on disk so the library
 * shows them before the backend answers.
 */
export class CachedSharedLibrary extends Query.Service<CachedSharedLibrary>()(
	'shared-instances/library/CachedSharedLibrary',
	{
		args: UserArgs,
		success: wire<ReadonlyArray<UninstalledSharedInstance>>(),
		error: ApiCallError,
		staleTime: 'Infinity',
		tags: [SharedInstanceLibraryTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) => () =>
				retryQuery()(
					Effect.map(local.call(localSharing.getCachedSharedLibrary), (summaries) =>
						summaries.map(fromCachedSummary),
					),
				),
		),
	)
}

/** The ids of the shared instances the account owns or joined. */
export class SharedInstanceIds extends Query.Service<SharedInstanceIds>()(
	'shared-instances/library/SharedInstanceIds',
	{
		args: UserArgs,
		success: wire<ReadonlyArray<string>>(),
		error: ApiCallError,
		staleTime: '1 minute',
		tags: [SharedInstanceLibraryTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ userId }) =>
					retryQuery()(
						backend.call(sharing.ListSharedInstances, {
							query: { user: userId, include_joined: true },
						}),
					),
		),
	)
}

/**
 * A shared instance as the library shows it before it is installed, or null while it is
 * quarantined or its latest version is not ready.
 */
export class SharedInstanceDetail extends Query.Service<SharedInstanceDetail>()(
	'shared-instances/library/SharedInstanceDetail',
	{
		args: { userId: Schema.String, sharedInstanceId: Schema.String },
		success: wire<UninstalledSharedInstance | null>(),
		error: ApiCallError,
		staleTime: '10 minutes',
		tags: [SharedInstanceLibraryTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Local]),
			([backend, local]) =>
				({ userId, sharedInstanceId }) =>
					retryQuery()(
						Effect.gen(function* () {
							const params = { id: sharedInstanceId }
							const [instance, version, { users }] = yield* Effect.all(
								[
									backend.call(sharing.GetSharedInstance, { params }),
									backend.call(sharing.GetLatestVersion, { params }),
									backend.call(sharing.ListInstanceUsers, { params }),
								],
								{ concurrency: 'unbounded' },
							)
							if (instance.quarantine || !version.ready) return null
							const ownerId = users.find((user) => user.join_type === 'owner')?.id ?? null
							const isOwner = ownerId === userId
							const iconPath = yield* Effect.provideService(
								shared_icon_path(instance.icon, instance.icon_config),
								Local,
								local,
							)
							return {
								type: 'uninstalled_shared_instance',
								id: getUninstalledSharedInstanceId(sharedInstanceId),
								shared_instance_id: sharedInstanceId,
								role: isOwner ? 'owner' : 'member',
								manager_id: isOwner ? null : ownerId,
								name: instance.name,
								...(iconPath ? { icon_path: iconPath } : {}),
								icon_config: instance.icon_config ?? null,
								game_version: version.game_version,
								// The backend stores the loader as the App sent it.
								loader: version.loader as InstanceLoader,
							} satisfies UninstalledSharedInstance
						}),
					),
		),
	)
}

/** The Modrinth users who own shared instances others share with the account, by sorted id. */
export class SharedInstanceOwners extends Query.Service<SharedInstanceOwners>()(
	'shared-instances/library/SharedInstanceOwners',
	{
		args: { ownerIds: Schema.Array(Schema.String) },
		success: wire<ReadonlyArray<ModrinthUser>>(),
		error: ApiCallError,
		staleTime: '5 minutes',
		tags: [SharedInstanceLibraryTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ ownerIds }) =>
					retryQuery()(local.call(cache.GetCachedUsers, { body: { ids: [...ownerIds] } })),
		),
	)
}

/**
 * What installing a shared instance would bring, and who manages it. The old key was the shared
 * instance alone; its name and manager are in the args here, as the fetch reads them.
 */
export class SharedInstanceInstallPreview extends Query.Service<SharedInstanceInstallPreview>()(
	'shared-instances/library/SharedInstanceInstallPreview',
	{
		args: {
			sharedInstanceId: Schema.String,
			name: Schema.String,
			managerId: Schema.NullOr(Schema.String),
		},
		success: wire<{ readonly preview: InstallPreview; readonly manager: ModrinthUser | null }>(),
		error: ApiCallError,
		staleTime: '1 minute',
		tags: [SharedInstanceLibraryTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ sharedInstanceId, name, managerId }) =>
					retryQuery()(
						Effect.all(
							{
								preview: local.call(installs.GetSharedInstanceInstallPreview, {
									params: { id: sharedInstanceId },
									query: { name },
								}),
								manager: managerId
									? local
											.call(cache.GetCachedUser, { params: { id: managerId }, query: {} })
											.pipe(Effect.orElseSucceed(() => null))
									: Effect.succeed(null),
							},
							{ concurrency: 'unbounded' },
						),
					),
		),
	)
}

/** The args of `SharedInstanceInstallPreview` for a library entry. */
export const installPreviewArgs = (instance: UninstalledSharedInstance) => ({
	sharedInstanceId: instance.shared_instance_id,
	name: instance.name,
	managerId: instance.manager_id,
})

/** Warms the library's shared instances before it opens: hidden ids, shared ids, then each one. */
export const prefetchSharedInstanceLibrary = (userId: string) =>
	Effect.gen(function* () {
		yield* ListHiddenInstances.prefetch({ userId })
		const sharedInstanceIds = yield* SharedInstanceIds.get({ userId })
		yield* Effect.forEach(
			[...new Set(sharedInstanceIds)],
			(sharedInstanceId) => Effect.ignore(SharedInstanceDetail.get({ userId, sharedInstanceId })),
			{ concurrency: 'unbounded', discard: true },
		)
	})
