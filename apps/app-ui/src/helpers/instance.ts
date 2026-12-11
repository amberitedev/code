import {
	desktop,
	type GlobalSyncedOptions,
	instanceGroups,
	instancePaths,
	launch,
	library,
	type LocalEvent,
	localSharing,
	type ScreenshotFile,
	type ScreenshotGroupImport,
	type ScreenshotGroupMembershipUpdate,
	type ScreenshotKey,
	screenshots,
	type SyncedOption,
	type SyncedOptionJoinResolution,
	syncedOptions,
	type SyncedServer,
} from '@amberite/contracts/app'
import type { SharedIconConfig as IconConfig } from '@amberite/contracts/backend'
import {
	type DownloadReason,
	type GameInstance as InstanceResponse,
	instanceContent,
	type InstanceInstallTarget,
	instances,
	instanceSharing,
	type InstallProjectWithDependenciesRequest,
	type InstanceSyncedOptions,
	type InstanceUpdate,
	type ProjectType,
} from '@amberite/contracts/engine'
import { Local, type LocalShape } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Fiber, Option, Stream } from 'effect'

import type {
	CacheBehaviour,
	ContentFileProjectType,
	GameInstance,
	SharedInstanceAttachment,
} from './types.ts'

export type {
	DownloadReason,
	InstallProjectWithDependenciesRequest as ResolveContentRequest,
	InstanceInstallCandidate,
	InstanceInstallTarget,
	LinkedModpackInfo,
	PackExportCandidate,
	ResolveContentPlan,
	SharedInstanceInvite,
	SharedInstanceInviteLink,
	SharedInstancePublishFile,
	SharedInstancePublishPreview,
	SharedInstanceRelinkPreview,
	SharedInstanceUser,
	SharedInstanceUsers,
} from '@amberite/contracts/engine'
export type {
	GlobalSyncedOptions,
	ScreenshotGroup,
	ScreenshotGroupImport,
	ScreenshotGroupMembershipUpdate,
	ScreenshotKey,
	SyncedOption,
	SyncedOptionJoinPreview,
	SyncedOptionJoinResolution,
	SyncedOptionsOverview,
	SyncedServer,
} from '@amberite/contracts/app'

/** An instance icon's URL: a web icon as it is, a file on this computer through the App. */
export const getInstanceIconUrl = (iconPath: string | null | undefined) =>
	Local.useSync((local): string | null => {
		if (!iconPath) return null
		if (iconPath.startsWith('http://') || iconPath.startsWith('https://')) return iconPath
		return local.fileUrl(iconPath)
	})

export const remove = (instanceId: string) =>
	Local.use((local) => local.call(instances.RemoveInstance, { params: { id: instanceId } }))

const NOT_SYNCED: InstanceSyncedOptions = {
	game_options: false,
	command_history: false,
	multiplayer_servers: false,
	creative_hotbars: false,
	screenshots: false,
	resource_packs: false,
	data_packs: false,
}

/** The engine's instances with what the App keeps about each: synced options and groups. */
const withDesktopFields = <E, R>(read: Effect.Effect<ReadonlyArray<InstanceResponse>, E, R>) =>
	Effect.gen(function* () {
		const local = yield* Local
		const [found, synced, groups] = yield* Effect.all(
			[
				read,
				local.call(syncedOptions.listInstancesSyncedOptions),
				local.call(instanceGroups.listInstanceGroupMemberships),
			],
			{ concurrency: 'unbounded' },
		)
		return found.map((instance): GameInstance => ({
			...instance,
			synced_options: synced[instance.id] ?? NOT_SYNCED,
			group_ids: groups[instance.id] ?? [],
		}))
	})

export const get = (instanceId: string) =>
	withDesktopFields(
		Local.use((local) =>
			local
				.call(instances.GetInstance, { params: { id: instanceId } })
				.pipe(Effect.map((instance) => (instance ? [instance] : []))),
		),
	).pipe(Effect.map(([instance]) => instance ?? null))

export const get_many = (instanceIds: ReadonlyArray<string>) =>
	withDesktopFields(
		Local.use((local) =>
			local.call(instances.GetInstances, { query: { ids: JSON.stringify(instanceIds) } }),
		),
	)

export const get_projects = (instanceId: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(instanceContent.ListInstanceProjects, {
			params: { id: instanceId },
			query: cacheBehaviour ? { cacheBehaviour } : {},
		}),
	)

export const get_installed_project_ids = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceContent.ListInstalledProjectIds, { params: { id: instanceId } }),
	)

export const get_install_candidates = (
	projectId: string,
	projectType: string,
	targets: ReadonlyArray<InstanceInstallTarget>,
) =>
	Local.use((local) =>
		local.call(instanceContent.ListInstallCandidates, {
			body: {
				project_id: projectId,
				project_type: projectType as ProjectType,
				targets: [...targets],
			},
		}),
	)

export const refresh_content_updates = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceContent.RefreshContentUpdates, { params: { id: instanceId } }),
	)

export const sync_content_files = (instanceId: string) =>
	Local.use((local) => local.call(instanceContent.SyncContentFiles, { params: { id: instanceId } }))

/** The instance's linked modpack with its version and owner, or null when it has none. */
export const get_linked_modpack_info = (instanceId: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(instanceContent.GetLinkedModpack, {
			params: { id: instanceId },
			query: cacheBehaviour ? { cacheBehaviour } : {},
		}),
	)

/**
 * How the content tab shows this computer's content files: embedded icons load from disk.
 * PORT: packages/ui/src/layouts/shared/content-tab/utils/content-item.ts `ContentItemMapping`.
 */
export const localContentMapping = Local.useSync((local) => ({
	iconUrl: (path: string) => local.fileUrl(path),
}))

export const get_full_path = (instanceId: string) =>
	Local.use((local) => local.call(instancePaths.getInstancePath, { params: { id: instanceId } }))

export const get_mod_full_path = (instanceId: string, projectPath: string) =>
	Local.use((local) =>
		local.call(instancePaths.getInstanceContentPath, {
			params: { id: instanceId },
			query: { project_path: projectPath },
		}),
	)

export type InstanceScreenshot = ScreenshotFile & {
	url: string
}

const withUrl = (local: LocalShape, screenshot: ScreenshotFile): InstanceScreenshot => ({
	...screenshot,
	url: local.fileUrl(screenshot.path, screenshot.modified_at),
})

const withUrls = <E, R>(read: Effect.Effect<ReadonlyArray<ScreenshotFile>, E, R>) =>
	Effect.flatMap(read, (files) =>
		Local.useSync((local) => files.map((screenshot) => withUrl(local, screenshot))),
	)

export const list_instance_screenshots = (instanceId: string) =>
	withUrls(
		Local.use((local) =>
			local.call(screenshots.listInstanceScreenshots, { params: { id: instanceId } }),
		),
	)

export const list_all_screenshots = () =>
	withUrls(Local.use((local) => local.call(screenshots.listScreenshots)))

export const list_synced_screenshots = () =>
	withUrls(Local.use((local) => local.call(screenshots.listSyncedScreenshots)))

export const save_edited_screenshot = (
	key: ScreenshotKey,
	pngBytes: Uint8Array,
	mode: 'create_copy' | 'replace_edit',
) =>
	Local.use((local) =>
		local
			.call(screenshots.saveEditedScreenshot, {
				query: { ...key, mode },
				body: new Blob([pngBytes.slice()], { type: 'image/png' }),
			})
			.pipe(Effect.map((screenshot) => withUrl(local, screenshot))),
	)

export const list_screenshot_groups = () =>
	Local.use((local) => local.call(screenshots.listScreenshotGroups))

export const create_screenshot_group = (name: string, screenshotIds: ReadonlyArray<string>) =>
	Local.use((local) =>
		local.call(screenshots.createScreenshotGroup, {
			body: { name, screenshot_ids: [...screenshotIds] },
		}),
	)

export const rename_screenshot_group = (id: string, newName: string) =>
	Local.use((local) =>
		local.call(screenshots.renameScreenshotGroup, { params: { id }, body: { name: newName } }),
	)

export const delete_screenshot_group = (id: string) =>
	Local.use((local) => local.call(screenshots.deleteScreenshotGroup, { params: { id } }))

export const set_screenshot_group_memberships = (
	updates: ReadonlyArray<ScreenshotGroupMembershipUpdate>,
) =>
	Local.use((local) =>
		local.call(screenshots.setScreenshotGroupMemberships, { body: [...updates] }),
	)

export const import_screenshot_groups = (groups: ReadonlyArray<ScreenshotGroupImport>) =>
	Local.use((local) => local.call(screenshots.importScreenshotGroups, { body: [...groups] }))

export const delete_screenshots = (keys: ReadonlyArray<ScreenshotKey>) =>
	Local.use((local) => local.call(screenshots.deleteScreenshots, { body: [...keys] }))

export const export_screenshots = (keys: ReadonlyArray<ScreenshotKey>, exportPath: string) =>
	Local.use((local) =>
		local.call(screenshots.exportScreenshots, {
			body: { keys: [...keys], export_path: exportPath },
		}),
	)

export const move_screenshots = (keys: ReadonlyArray<ScreenshotKey>, targetInstanceId: string) =>
	Local.use((local) =>
		local.call(screenshots.moveScreenshots, {
			body: { keys: [...keys], target_instance_id: targetInstanceId },
		}),
	)

export const open_screenshot = (key: ScreenshotKey) =>
	Local.use((local) => local.call(desktop.openFolder, { body: { folder: 'screenshot', ...key } }))

/** Turns one synced option on or off for the instance, and reads the instance back. */
export const set_synced_option = (
	instanceId: string,
	option: SyncedOption,
	enabled: boolean,
	resolution?: SyncedOptionJoinResolution,
) =>
	Local.use((local) =>
		local.call(syncedOptions.setInstanceSyncedOption, {
			params: { id: instanceId },
			body: { option, enabled, ...(resolution && { resolution }) },
		}),
	).pipe(
		Effect.andThen(get(instanceId)),
		Effect.flatMap((instance) =>
			instance
				? Effect.succeed(instance)
				: Effect.fail(ApiCallError.of(404, 'instance_not_found', `Instance ${instanceId} is gone`)),
		),
	)

export function isSyncedOptionAvailable(option: SyncedOption): boolean {
	return option !== 'data_packs'
}

export const get_synced_option_join_preview = (instanceId: string, option: SyncedOption) =>
	Local.use((local) =>
		local.call(syncedOptions.previewSyncedOptionJoin, {
			params: { id: instanceId },
			query: { option },
		}),
	)

export const get_synced_options_overview = (instanceId: string) =>
	Local.use((local) =>
		local.call(syncedOptions.getInstanceSyncedOptions, { params: { id: instanceId } }),
	)

export const get_global_synced_options = () =>
	Local.use((local) => local.call(syncedOptions.getGlobalSyncedOptions))

export const get_initialized_synced_options = () =>
	Local.use((local) => local.call(syncedOptions.getInitializedSyncedOptions))

export const set_global_synced_option = (
	option: SyncedOption,
	enabled: boolean,
	baseInstanceId?: string,
): Effect.Effect<GlobalSyncedOptions, ApiCallError, Local> =>
	Local.use((local) =>
		local.call(syncedOptions.setGlobalSyncedOption, {
			body: {
				option,
				enabled,
				...(baseInstanceId !== undefined && { base_instance_id: baseInstanceId }),
			},
		}),
	)

export const get_command_history = () =>
	Local.use((local) => local.call(syncedOptions.getCommandHistory))

export const set_command_history = (contents: string) =>
	Local.use((local) => local.call(syncedOptions.setCommandHistory, { body: { contents } }))

export const list_synced_servers = () =>
	Local.use((local) => local.call(syncedOptions.listSyncedServers))

export const update_synced_server = (server: SyncedServer) =>
	Local.use((local) => local.call(syncedOptions.updateSyncedServer, { body: server }))

export const remove_synced_server = (serverId: string) =>
	Local.use((local) => local.call(syncedOptions.removeSyncedServer, { params: { id: serverId } }))

/** The Java major version this instance's Minecraft version and loader run on. */
export const getRecommendedJavaVersion = (instanceId: string) =>
	Local.use((local) =>
		local.call(instances.GetRecommendedJavaVersion, { params: { id: instanceId } }),
	)

export const getLinkedModpackContentCounts = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceContent.CountLinkedModpackContent, { params: { id: instanceId } }),
	)

export const list = () =>
	withDesktopFields(Local.use((local) => local.call(instances.ListInstances)))

/** Adds a version's project to an instance. Succeeds with the new file's path. */
export const add_project_from_version = (
	instanceId: string,
	versionId: string,
	reason: DownloadReason,
	dependentOnVersionId?: string,
) =>
	Local.use((local) =>
		local.call(instanceContent.AddProjectFromVersion, {
			params: { id: instanceId },
			body: {
				version_id: versionId,
				reason,
				...(dependentOnVersionId !== undefined && {
					dependent_on_version_id: dependentOnVersionId,
				}),
			},
		}),
	)

export const install_project_with_dependencies = (
	instanceId: string,
	request: InstallProjectWithDependenciesRequest,
) =>
	Local.use((local) =>
		local.call(instanceContent.InstallProjectWithDependencies, {
			params: { id: instanceId },
			body: request,
		}),
	)

/** Adds a file on this computer to an instance. Succeeds with the new file's path. */
export const add_project_from_path = (
	instanceId: string,
	projectPath: string,
	projectType?: ContentFileProjectType,
) =>
	Local.use((local) =>
		local.call(instancePaths.addProjectFromPath, {
			params: { id: instanceId },
			body: { path: projectPath, ...(projectType && { project_type: projectType }) },
		}),
	)

export const is_file_on_modrinth = (projectPath: string) =>
	Local.use((local) =>
		local.call(instancePaths.checkFileOnModrinth, { body: { path: projectPath } }),
	)

export const remove_project = (instanceId: string, projectPath: string) =>
	Local.use((local) =>
		local.call(instanceContent.RemoveProject, {
			params: { id: instanceId },
			body: { project_path: projectPath },
		}),
	)

/** Updates a managed Modrinth instance to `versionId`, as an install job. */
export const update_managed_modrinth_version = (instanceId: string, versionId: string) =>
	Local.use((local) =>
		local.call(instanceContent.UpdateModpackVersion, {
			params: { id: instanceId },
			body: { version_id: versionId },
		}),
	)

/** Repairs a managed Modrinth instance, as an install job. */
export const update_repair_modrinth = (instanceId: string) =>
	Local.use((local) => local.call(instanceContent.RepairModpack, { params: { id: instanceId } }))

/**
 * Exports an instance to an `.mrpack`. `includedOverrides` and `excludedOverrides` are inherited
 * path rules for the files in the export.
 */
export const export_instance_mrpack = (
	instanceId: string,
	exportLocation: string,
	includedOverrides: ReadonlyArray<string>,
	excludedOverrides: ReadonlyArray<string>,
	versionId?: string,
	description?: string,
	name?: string,
) =>
	Local.use((local) =>
		local.call(instancePaths.exportMrpack, {
			params: { id: instanceId },
			body: {
				location: exportLocation,
				included_overrides: [...includedOverrides],
				excluded_overrides: [...excludedOverrides],
				...(versionId !== undefined && { version_id: versionId }),
				...(description !== undefined && { description }),
				...(name !== undefined && { name }),
			},
		}),
	)

/** The exportable direct children of `parent`, for `export_instance_mrpack`'s overrides. */
export const get_pack_export_candidates = (instanceId: string, parent?: string) =>
	Local.use((local) =>
		local.call(instanceContent.ListPackExportCandidates, {
			params: { id: instanceId },
			query: parent !== undefined ? { parent } : {},
		}),
	)

/** Starts Minecraft with the instance, joining `serverAddress` when given. */
export const run = (instanceId: string, serverAddress: string | null = null) =>
	Local.use((local) =>
		local.call(launch.playInstance, {
			body: { instance_id: instanceId, server_address: serverAddress },
		}),
	)

export const kill = (instanceId: string) =>
	Local.use((local) => local.call(instances.KillInstance, { params: { id: instanceId } }))

export const edit = (instanceId: string, editInstance: InstanceUpdate) =>
	Local.use((local) =>
		local.call(instances.EditInstance, { params: { id: instanceId }, body: editInstance }),
	)

export const edit_icon = (instanceId: string, iconPath: string | null) =>
	Local.use((local) =>
		local.call(instancePaths.setInstanceIconFromPath, {
			params: { id: instanceId },
			body: { path: iconPath },
		}),
	)

export const edit_generated_icon = (
	instanceId: string,
	config: IconConfig,
	symbolBytes: ReadonlyArray<number>,
) =>
	Local.use((local) =>
		local.call(library.setGeneratedInstanceIcon, {
			params: { id: instanceId },
			body: { config, symbol_bytes: [...symbolBytes], only_if_empty: false },
		}),
	).pipe(
		Effect.flatMap((path) =>
			path === null
				? Effect.fail(ApiCallError.of(0, 'unknown', 'The instance icon was not set.'))
				: Effect.succeed(path),
		),
	)

/** Sets the generated icon only when the instance has none. Succeeds with whether it was set. */
export const edit_generated_icon_if_empty = (
	instanceId: string,
	config: IconConfig,
	symbolBytes: ReadonlyArray<number>,
) =>
	Local.use((local) =>
		local.call(library.setGeneratedInstanceIcon, {
			params: { id: instanceId },
			body: { config, symbol_bytes: [...symbolBytes], only_if_empty: true },
		}),
	).pipe(Effect.map((result) => result !== null))

export const cache_generated_icon = (
	config: IconConfig,
	symbolBytes: ReadonlyArray<number>,
	addToRecents = false,
) =>
	Local.use((local) =>
		local.call(library.cacheGeneratedIcon, {
			body: { config, symbol_bytes: [...symbolBytes], add_to_recents: addToRecents },
		}),
	)

/** The bytes of an icon editor symbol, which the App draws its icons from. */
export const loadSymbolBytes = (asset: string) =>
	Effect.tryPromise({
		try: async () => {
			const response = await fetch(asset)
			if (!response.ok) throw new Error('Failed to load the icon symbol.')
			return Array.from(new Uint8Array(await response.arrayBuffer()))
		},
		catch: (error) =>
			ApiCallError.of(0, 'network_error', error instanceof Error ? error.message : String(error)),
	})

// PORT: packages/ui/src/components/base/icon-editor-modal/editor-catalog.ts `getIconSymbolAsset`.
const getIconSymbolAsset = (_symbol: string): string | undefined => undefined

/**
 * A share's icon as an instance icon path or URL. A share made in the icon editor arrives as its
 * settings only, so it is drawn here, cached by content. Null when there is none to show.
 */
export const shared_icon_path = (
	icon: string | null | undefined,
	config: IconConfig | null | undefined,
): Effect.Effect<string | null, ApiCallError, Local> => {
	if (icon) return Effect.succeed(icon)
	const asset = config ? getIconSymbolAsset(config.symbol) : undefined
	if (!config || !asset) return Effect.succeed(null)
	return Effect.flatMap(loadSymbolBytes(asset), (bytes) => cache_generated_icon(config, bytes))
}

export const get_recent_icon_configs = () =>
	Local.use((local) => local.call(library.listRecentIconConfigs))

export const can_current_user_use_shared_instances = () =>
	Local.use((local) => local.call(localSharing.canUseSharedInstances))

export const get_shared_instance_users = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.GetSharedInstanceUsers, { params: { id: instanceId } }),
	)

export const invite_shared_instance_users = (instanceId: string, userIds: ReadonlyArray<string>) =>
	Local.use((local) =>
		local.call(instanceSharing.InviteSharedInstanceUsers, {
			params: { id: instanceId },
			body: { user_ids: [...userIds] },
		}),
	)

export const create_shared_instance_invite_link = (
	instanceId: string,
	options: {
		readonly maxAgeSeconds?: number
		readonly maxUses?: number
		readonly replaceInviteId?: string
	} = {},
) =>
	Local.use((local) =>
		local.call(instanceSharing.CreateSharedInstanceInviteLink, {
			params: { id: instanceId },
			body: {
				max_age_seconds: options.maxAgeSeconds ?? null,
				max_uses: options.maxUses ?? null,
				replace_invite_id: options.replaceInviteId ?? null,
			},
		}),
	)

export const get_shared_instance_invites = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.ListSharedInstanceInvites, { params: { id: instanceId } }),
	)

export const revoke_shared_instance_invite = (instanceId: string, inviteId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.RevokeSharedInstanceInvite, {
			params: { id: instanceId, invite_id: inviteId },
		}),
	)

export const remove_shared_instance_users = (
	instanceId: string,
	userIds: ReadonlyArray<string>,
	hasPendingRecipients: boolean,
) =>
	Local.use((local) =>
		local.call(instanceSharing.RemoveSharedInstanceUsers, {
			params: { id: instanceId },
			body: { user_ids: [...userIds], has_pending_recipients: hasPendingRecipients },
		}),
	)

export const get_shared_instance_publish_preview = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.GetSharedInstancePublishPreview, { params: { id: instanceId } }),
	)

/**
 * `serverCoreId` is a Core the account owns that runs a linked server of this instance. The
 * backend then keeps the share's home copy on it.
 */
export const publish_shared_instance = (
	instanceId: string,
	filePaths: ReadonlyArray<string>,
	removedPaths: ReadonlyArray<string>,
	serverCoreId: string | null,
	onProgress: (uploadedBytes: number, totalBytes: number) => void,
): Effect.Effect<SharedInstanceAttachment, ApiCallError, Local> =>
	Effect.gen(function* () {
		const local = yield* Local
		const op = crypto.randomUUID()
		// PORT: platform/ops.ts `runOp` (A1), which also ends an op a resync lost. Use it once it lands.
		const ended = yield* Effect.scoped(
			Effect.gen(function* () {
				// One stream, so every progress event before the end is reported.
				const end = yield* local.events.all.pipe(
					Stream.tap((event) =>
						Effect.sync(() => {
							if (event.type === 'progress' && event.payload.op === op) {
								onProgress(event.payload.done, event.payload.total ?? event.payload.done)
							}
						}),
					),
					Stream.filter(
						(event): event is Extract<LocalEvent, { type: 'op_ended' }> =>
							event.type === 'op_ended' && event.payload.op === op,
					),
					Stream.runHead,
					Effect.forkScoped({ startImmediately: true }),
				)
				yield* local.call(localSharing.publishSharedInstance, {
					body: {
						op,
						instance_id: instanceId,
						file_paths: [...filePaths],
						removed_paths: [...removedPaths],
						server_core_id: serverCoreId,
					},
				})
				return yield* Fiber.join(end)
			}),
		)
		const error = Option.getOrUndefined(ended)?.payload.error
		if (error) return yield* Effect.fail(ApiCallError.of(500, error.error, error.description))
		const attachment = (yield* get(instanceId))?.shared_instance
		if (!attachment) {
			return yield* Effect.fail(
				ApiCallError.of(0, 'unknown', `Instance ${instanceId} has no share`),
			)
		}
		return attachment
	})

export const get_shared_instance_publish_support_details = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.GetSharedInstancePublishSupportDetails, {
			params: { id: instanceId },
		}),
	)

export const unlink_shared_instance = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.UnlinkSharedInstance, { params: { id: instanceId } }),
	)

export const unpublish_shared_instance = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.UnpublishSharedInstance, { params: { id: instanceId } }),
	)

/** The instance's share, created with its first version when it has none, so it can run servers. */
export const ensure_shared_instance = (instanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.EnsureSharedInstance, { params: { id: instanceId } }),
	)

/** Resolves a pasted invite link or ID to the shared instance an instance would be relinked to. */
export const getSharedInstanceRelinkPreview = (instanceId: string, input: string) =>
	Local.use((local) =>
		local.call(instanceSharing.GetSharedInstanceRelinkPreview, {
			params: { id: instanceId },
			query: { input },
		}),
	)

/** Links an instance back to a shared instance the current user owns. */
export const relinkSharedInstance = (instanceId: string, sharedInstanceId: string) =>
	Local.use((local) =>
		local.call(instanceSharing.RelinkSharedInstance, {
			params: { id: instanceId },
			body: { shared_instance_id: sharedInstanceId },
		}),
	)
