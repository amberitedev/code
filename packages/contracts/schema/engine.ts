import * as Schema from 'effect/Schema'
import { Raw, Stream, endpoint } from './endpoint'
import { ModLoader, ReleaseChannel, StoreUsage } from './protocol'
import { IconConfig } from '@modrinth/content-management'
import { RemovedFile, UserIds } from './protocol'

export const LoadingBarType = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('legacy_data_migration'),
	}),
	Schema.Struct({
		type: Schema.Literal('directory_move'),
		old: Schema.String,
		new: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('java_download'),
		version: Schema.Number,
	}),
	Schema.Struct({
		type: Schema.Literal('pack_file_download'),
		instance_id: Schema.String,
		pack_name: Schema.String,
		icon: Schema.NullOr(Schema.String),
		pack_version: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('pack_download'),
		instance_id: Schema.String,
		pack_name: Schema.String,
		icon: Schema.NullOr(Schema.String),
		pack_id: Schema.NullOr(Schema.String),
		pack_version: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('pack_import'),
		pack_name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('minecraft_download'),
		instance_id: Schema.String,
		instance_name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('zip_extract'),
		instance_id: Schema.String,
		instance_name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('pack_export'),
		instance_id: Schema.String,
		instance_name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('config_change'),
		new_path: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('copy_instance'),
		import_location: Schema.String,
		instance_name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('launcher_update'),
		version: Schema.String,
		current_version: Schema.String,
	}),
])
export type LoadingBarType = typeof LoadingBarType.Type

export const LoadingPayload = Schema.Struct({
	event: LoadingBarType,
	loader_uuid: Schema.String,
	fraction: Schema.NullOr(Schema.Number),
	message: Schema.String,
})
export type LoadingPayload = typeof LoadingPayload.Type

export const ProcessPayloadType = Schema.Literals(['launched', 'finished'])
export type ProcessPayloadType = typeof ProcessPayloadType.Type

export const ProcessPayload = Schema.Struct({
	instance_id: Schema.String,
	uuid: Schema.String,
	event: ProcessPayloadType,
	/** On `Finished`: the game exited with a failure without being stopped. */
	crashed: Schema.Boolean,
	message: Schema.String,
})
export type ProcessPayload = typeof ProcessPayload.Type

export const InstancePayload = Schema.Union([
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('created'),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('synced'),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('servers_updated'),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('screenshots_updated'),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('world_updated'),
		world: Schema.String,
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('server_joined'),
		host: Schema.String,
		port: Schema.Number,
		timestamp: Schema.String,
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('edited'),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('content_install_finished'),
		project_ids: Schema.Array(Schema.String),
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('content_install_failed'),
		project_ids: Schema.Array(Schema.String),
		message: Schema.String,
	}),
	Schema.Struct({
		instance_id: Schema.String,
		event: Schema.Literal('removed'),
	}),
])
export type InstancePayload = typeof InstancePayload.Type

export const InstallJobKind = Schema.Literals([
	'create_instance',
	'create_modpack_instance',
	'create_shared_instance',
	'import_instance',
	'duplicate_instance',
	'install_existing_instance',
	'install_pack_to_existing_instance',
	'update_shared_instance',
	'bulk_update_content',
])
export type InstallJobKind = typeof InstallJobKind.Type

export const InstallJobStatus = Schema.Literals([
	'queued',
	'running',
	'succeeded',
	'failed',
	'interrupted',
	'canceled',
])
export type InstallJobStatus = typeof InstallJobStatus.Type

export const InstallTarget = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('new_instance'),
		instance_id: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('existing_instance'),
		instance_id: Schema.String,
	}),
])
export type InstallTarget = typeof InstallTarget.Type

export const InstallPhaseId = Schema.Literals([
	'preparing_instance',
	'resolving_pack',
	'downloading_pack_file',
	'reading_pack_manifest',
	'downloading_content',
	'extracting_overrides',
	'resolving_minecraft',
	'resolving_loader',
	'preparing_java',
	'downloading_minecraft',
	'running_loader_processors',
	'finalizing',
	'rolling_back',
])
export type InstallPhaseId = typeof InstallPhaseId.Type

export const InstallProgressSecondary = Schema.Struct({
	current: Schema.Number,
	total: Schema.Number,
})
export type InstallProgressSecondary = typeof InstallProgressSecondary.Type

export const InstallProgress = Schema.Struct({
	current: Schema.Number,
	total: Schema.Number,
	secondary: Schema.optionalKey(InstallProgressSecondary),
})
export type InstallProgress = typeof InstallProgress.Type

export const InstallJavaStep = Schema.Literals([
	'resolving',
	'fetching_metadata',
	'downloading',
	'extracting',
	'validating',
])
export type InstallJavaStep = typeof InstallJavaStep.Type

export const ImportLauncherType = Schema.Literals([
	'MultiMC',
	'PrismLauncher',
	'ATLauncher',
	'GDLauncher',
	'Curseforge',
	'Unknown',
])
export type ImportLauncherType = typeof ImportLauncherType.Type

export const InstallPhaseDetails = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('empty'),
	}),
	Schema.Struct({
		type: Schema.Literal('instance'),
		name: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('minecraft'),
		game_version: Schema.String,
		loader: ModLoader,
	}),
	Schema.Struct({
		type: Schema.Literal('java'),
		major_version: Schema.Number,
		step: InstallJavaStep,
	}),
	Schema.Struct({
		type: Schema.Literal('modpack'),
		project_id: Schema.NullOr(Schema.String),
		version_id: Schema.NullOr(Schema.String),
		title: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('import'),
		launcher_type: ImportLauncherType,
		instance_folder: Schema.String,
	}),
])
export type InstallPhaseDetails = typeof InstallPhaseDetails.Type

export const InstallJobDisplay = Schema.Struct({
	title: Schema.String,
	icon: Schema.NullOr(Schema.String),
})
export type InstallJobDisplay = typeof InstallJobDisplay.Type

export const InstallApiErrorDetails = Schema.Struct({
	error: Schema.String,
	status: Schema.optionalKey(Schema.Number),
	method: Schema.optionalKey(Schema.String),
	url: Schema.optionalKey(Schema.String),
	route: Schema.optionalKey(Schema.String),
})
export type InstallApiErrorDetails = typeof InstallApiErrorDetails.Type

export const InstallErrorContext = Schema.Struct({
	operation: Schema.String,
	source_path: Schema.optionalKey(Schema.String),
	target_path: Schema.optionalKey(Schema.String),
	file_path: Schema.optionalKey(Schema.String),
	entry_path: Schema.optionalKey(Schema.String),
	urls: Schema.Array(Schema.String),
	expected_hash: Schema.optionalKey(Schema.String),
	expected_size: Schema.optionalKey(Schema.Number),
	project_id: Schema.optionalKey(Schema.String),
	version_id: Schema.optionalKey(Schema.String),
	minecraft_version: Schema.optionalKey(Schema.String),
	loader: Schema.optionalKey(Schema.String),
	java_version: Schema.optionalKey(Schema.Number),
	os: Schema.optionalKey(Schema.String),
	arch: Schema.optionalKey(Schema.String),
})
export type InstallErrorContext = typeof InstallErrorContext.Type

export const InstallErrorView = Schema.Struct({
	code: Schema.String,
	phase: Schema.optionalKey(InstallPhaseId),
	message: Schema.String,
	api: Schema.optionalKey(InstallApiErrorDetails),
	context: Schema.optionalKey(InstallErrorContext),
})
export type InstallErrorView = typeof InstallErrorView.Type

export const InstallJobSnapshot = Schema.Struct({
	content_count: Schema.NullOr(Schema.Number),
	job_id: Schema.String,
	instance_id: Schema.NullOr(Schema.String),
	kind: InstallJobKind,
	status: InstallJobStatus,
	paused: Schema.Boolean,
	canceling: Schema.Boolean,
	can_pause: Schema.Boolean,
	can_cancel: Schema.Boolean,
	target: InstallTarget,
	phase: InstallPhaseId,
	progress: Schema.NullOr(InstallProgress),
	details: InstallPhaseDetails,
	display: Schema.NullOr(InstallJobDisplay),
	error: Schema.NullOr(InstallErrorView),
	rollback_error: Schema.NullOr(InstallErrorView),
	created: Schema.String,
	modified: Schema.String,
	finished: Schema.NullOr(Schema.String),
})
export type InstallJobSnapshot = typeof InstallJobSnapshot.Type

export const WarningPayload = Schema.Struct({
	message: Schema.String,
})
export type WarningPayload = typeof WarningPayload.Type

export const Log4jEvent = Schema.Struct({
	timestamp_millis: Schema.NullOr(Schema.Number),
	logger_name: Schema.NullOr(Schema.String),
	level: Schema.NullOr(Schema.String),
	thread_name: Schema.NullOr(Schema.String),
	message: Schema.NullOr(Schema.String),
	throwable: Schema.NullOr(Schema.String),
})
export type Log4jEvent = typeof Log4jEvent.Type

export const LogPayload = Schema.Union([
	Schema.Struct({
		instance_id: Schema.String,
		type: Schema.Literal('log4j'),
		...Log4jEvent.fields,
	}),
	Schema.Struct({
		instance_id: Schema.String,
		type: Schema.Literal('legacy'),
		message: Schema.String,
	}),
])
export type LogPayload = typeof LogPayload.Type

export const EngineEvent = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('loading'),
		payload: LoadingPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('process'),
		payload: ProcessPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('instance'),
		payload: InstancePayload,
	}),
	Schema.Struct({
		type: Schema.Literal('install_job'),
		payload: InstallJobSnapshot,
	}),
	Schema.Struct({
		type: Schema.Literal('warning'),
		payload: WarningPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('log'),
		payload: LogPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('files_changed'),
		payload: Schema.Struct({
			instance_id: Schema.String,
		}),
	}),
])
export type EngineEvent = typeof EngineEvent.Type

export const InstancePayloadType = Schema.Union([
	Schema.Struct({
		event: Schema.Literal('created'),
	}),
	Schema.Struct({
		event: Schema.Literal('synced'),
	}),
	Schema.Struct({
		event: Schema.Literal('servers_updated'),
	}),
	Schema.Struct({
		event: Schema.Literal('screenshots_updated'),
	}),
	Schema.Struct({
		event: Schema.Literal('world_updated'),
		world: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('server_joined'),
		host: Schema.String,
		port: Schema.Number,
		timestamp: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('edited'),
	}),
	Schema.Struct({
		event: Schema.Literal('content_install_finished'),
		project_ids: Schema.Array(Schema.String),
	}),
	Schema.Struct({
		event: Schema.Literal('content_install_failed'),
		project_ids: Schema.Array(Schema.String),
		message: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('removed'),
	}),
])
export type InstancePayloadType = typeof InstancePayloadType.Type

export const LogEvent = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('log4j'),
		...Log4jEvent.fields,
	}),
	Schema.Struct({
		type: Schema.Literal('legacy'),
		message: Schema.String,
	}),
])
export type LogEvent = typeof LogEvent.Type

export const LoadingBar = Schema.Struct({
	loading_bar_uuid: Schema.String,
	message: Schema.String,
	total: Schema.Number,
	current: Schema.Number,
	bar_type: LoadingBarType,
})
export type LoadingBar = typeof LoadingBar.Type

export const InstanceInstallStage = Schema.Literals([
	'installed',
	'minecraft_installing',
	'pack_installed',
	'pack_installing',
	'not_installed',
])
export type InstanceInstallStage = typeof InstanceInstallStage.Type

export const InstanceLink = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('modrinth_modpack'),
		project_id: Schema.String,
		version_id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('server_project'),
		project_id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('server_project_modpack'),
		server_project_id: Schema.String,
		content_project_id: Schema.NullOr(Schema.String),
		content_version_id: Schema.String,
		project_id: Schema.NullOr(Schema.String),
		version_id: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('imported_modpack'),
		project_id: Schema.NullOr(Schema.String),
		version_id: Schema.NullOr(Schema.String),
		name: Schema.NullOr(Schema.String),
		version_number: Schema.NullOr(Schema.String),
		filename: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('modrinth_hosting'),
		server_id: Schema.String,
		instance_ids: Schema.Array(Schema.String),
		active_instance_id: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('shared_instance'),
		modpack_project_id: Schema.NullOr(Schema.String),
		modpack_version_id: Schema.NullOr(Schema.String),
	}),
])
export type InstanceLink = typeof InstanceLink.Type

export const SharedInstanceRole = Schema.Literals(['owner', 'member'])
export type SharedInstanceRole = typeof SharedInstanceRole.Type

export const ContentSetSyncStatus = Schema.Literals([
	'unknown',
	'up_to_date',
	'update_available',
	'applying',
	'stale',
	'not_ready',
	'error',
])
export type ContentSetSyncStatus = typeof ContentSetSyncStatus.Type

export const SharedInstanceAttachment = Schema.Struct({
	id: Schema.String,
	role: SharedInstanceRole,
	manager_id: Schema.NullOr(Schema.String),
	server_manager_name: Schema.NullOr(Schema.String),
	server_manager_icon_url: Schema.NullOr(Schema.String),
	linked_user_id: Schema.NullOr(Schema.String),
	status: ContentSetSyncStatus,
	applied_version: Schema.NullOr(Schema.Number),
	latest_version: Schema.NullOr(Schema.Number),
	restored_from_remote: Schema.Boolean,
})
export type SharedInstanceAttachment = typeof SharedInstanceAttachment.Type

export const MemorySettings = Schema.Struct({
	maximum: Schema.Number,
})
export type MemorySettings = typeof MemorySettings.Type

export const WindowSize = Schema.Tuple([Schema.Number, Schema.Number])
export type WindowSize = typeof WindowSize.Type

export const Hooks = Schema.Struct({
	pre_launch: Schema.String,
	wrapper: Schema.String,
	post_exit: Schema.String,
})
export type Hooks = typeof Hooks.Type

export const SandboxMode = Schema.Literals(['never', 'unrecognized', 'always'])
export type SandboxMode = typeof SandboxMode.Type

export const SandboxOverrides = Schema.Struct({
	mode: Schema.NullOr(SandboxMode),
	allow_network: Schema.NullOr(Schema.Boolean),
	allow_downloads: Schema.NullOr(Schema.Boolean),
	allow_documents: Schema.NullOr(Schema.Boolean),
	extra_paths: Schema.NullOr(Schema.Array(Schema.String)),
})
export type SandboxOverrides = typeof SandboxOverrides.Type

export const InstanceTabVisibility = Schema.Struct({
	files: Schema.Boolean,
	worlds: Schema.Boolean,
	screenshots: Schema.Boolean,
})
export type InstanceTabVisibility = typeof InstanceTabVisibility.Type

export const GameInstance = Schema.Struct({
	id: Schema.String,
	path: Schema.String,
	install_stage: InstanceInstallStage,
	launcher_feature_version: Schema.String,
	name: Schema.String,
	icon_path: Schema.NullOr(Schema.String),
	icon_config: Schema.NullOr(IconConfig),
	game_version: Schema.String,
	protocol_version: Schema.NullOr(Schema.Number),
	loader: ModLoader,
	loader_version: Schema.NullOr(Schema.String),
	link: Schema.NullOr(InstanceLink),
	shared_instance: Schema.NullOr(SharedInstanceAttachment),
	quarantined: Schema.Boolean,
	launch_blocked: Schema.Boolean,
	content_locked: Schema.Boolean,
	update_channel: ReleaseChannel,
	created: Schema.String,
	modified: Schema.String,
	last_played: Schema.NullOr(Schema.String),
	submitted_time_played: Schema.Number,
	recent_time_played: Schema.Number,
	java_path: Schema.NullOr(Schema.String),
	extra_launch_args: Schema.NullOr(Schema.Array(Schema.String)),
	custom_env_vars: Schema.NullOr(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
	memory: Schema.NullOr(MemorySettings),
	force_fullscreen: Schema.NullOr(Schema.Boolean),
	game_resolution: Schema.NullOr(WindowSize),
	hooks: Hooks,
	sandbox: SandboxOverrides,
	visible_tabs: InstanceTabVisibility,
})
export type GameInstance = typeof GameInstance.Type

export const InstanceSyncedOptions = Schema.Struct({
	game_options: Schema.Boolean,
	command_history: Schema.Boolean,
	multiplayer_servers: Schema.Boolean,
	creative_hotbars: Schema.Boolean,
	screenshots: Schema.Boolean,
	resource_packs: Schema.Boolean,
	data_packs: Schema.Boolean,
})
export type InstanceSyncedOptions = typeof InstanceSyncedOptions.Type

export const SandboxSettings = Schema.Struct({
	mode: SandboxMode,
	allow_network: Schema.Boolean,
	allow_downloads: Schema.Boolean,
	allow_documents: Schema.Boolean,
	extra_paths: Schema.Array(Schema.String),
})
export type SandboxSettings = typeof SandboxSettings.Type

export const InstanceRef = Schema.Struct({
	id: Schema.String,
})
export type InstanceRef = typeof InstanceRef.Type

export const InstanceIds = Schema.Struct({
	/** A JSON array of ids. */
	ids: Schema.String,
})
export type InstanceIds = typeof InstanceIds.Type

export const DisplayStatus = Schema.Literals(['normal', 'hidden', 'favorite'])
export type DisplayStatus = typeof DisplayStatus.Type

export const SingleplayerGameMode = Schema.Literals([
	'survival',
	'creative',
	'adventure',
	'spectator',
])
export type SingleplayerGameMode = typeof SingleplayerGameMode.Type

export const ServerSource = Schema.Literals([
	'user_synced',
	'modpack',
	'linked_server_project',
	'local_desynced',
])
export type ServerSource = typeof ServerSource.Type

export const ServerPackStatus = Schema.Literals(['enabled', 'disabled', 'prompt'])
export type ServerPackStatus = typeof ServerPackStatus.Type

export const World = Schema.Union([
	Schema.Struct({
		name: Schema.String,
		last_played: Schema.optionalKey(Schema.String),
		icon: Schema.optionalKey(Schema.String),
		display_status: DisplayStatus,
		type: Schema.Literal('singleplayer'),
		path: Schema.String,
		game_mode: SingleplayerGameMode,
		hardcore: Schema.Boolean,
		locked: Schema.Boolean,
	}),
	Schema.Struct({
		name: Schema.String,
		last_played: Schema.optionalKey(Schema.String),
		icon: Schema.optionalKey(Schema.String),
		display_status: DisplayStatus,
		type: Schema.Literal('server'),
		index: Schema.Number,
		server_id: Schema.String,
		source: ServerSource,
		address: Schema.String,
		pack_status: ServerPackStatus,
		project_id: Schema.optionalKey(Schema.String),
		content_kind: Schema.optionalKey(Schema.String),
	}),
])
export type World = typeof World.Type

export const WorldWithInstance = Schema.Union([
	Schema.Struct({
		instance_id: Schema.String,
		name: Schema.String,
		last_played: Schema.optionalKey(Schema.String),
		icon: Schema.optionalKey(Schema.String),
		display_status: DisplayStatus,
		type: Schema.Literal('singleplayer'),
		path: Schema.String,
		game_mode: SingleplayerGameMode,
		hardcore: Schema.Boolean,
		locked: Schema.Boolean,
	}),
	Schema.Struct({
		instance_id: Schema.String,
		name: Schema.String,
		last_played: Schema.optionalKey(Schema.String),
		icon: Schema.optionalKey(Schema.String),
		display_status: DisplayStatus,
		type: Schema.Literal('server'),
		index: Schema.Number,
		server_id: Schema.String,
		source: ServerSource,
		address: Schema.String,
		pack_status: ServerPackStatus,
		project_id: Schema.optionalKey(Schema.String),
		content_kind: Schema.optionalKey(Schema.String),
	}),
])
export type WorldWithInstance = typeof WorldWithInstance.Type

export const WorldDetails = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('singleplayer'),
		path: Schema.String,
		game_mode: SingleplayerGameMode,
		hardcore: Schema.Boolean,
		locked: Schema.Boolean,
	}),
	Schema.Struct({
		type: Schema.Literal('server'),
		index: Schema.Number,
		server_id: Schema.String,
		source: ServerSource,
		address: Schema.String,
		pack_status: ServerPackStatus,
		project_id: Schema.optionalKey(Schema.String),
		content_kind: Schema.optionalKey(Schema.String),
	}),
])
export type WorldDetails = typeof WorldDetails.Type

export const WorldType = Schema.Literals(['singleplayer', 'server'])
export type WorldType = typeof WorldType.Type

export const DesyncServerMode = Schema.Literals([
	'keep_in_other_instances',
	'remove_from_other_instances',
])
export type DesyncServerMode = typeof DesyncServerMode.Type

export const ProtocolVersion = Schema.Struct({
	version: Schema.Number,
	legacy: Schema.Boolean,
})
export type ProtocolVersion = typeof ProtocolVersion.Type

export const ServerGameProfile = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
})
export type ServerGameProfile = typeof ServerGameProfile.Type

export const ServerPlayers = Schema.Struct({
	max: Schema.Number,
	online: Schema.Number,
	sample: Schema.Array(ServerGameProfile),
})
export type ServerPlayers = typeof ServerPlayers.Type

export const ServerVersion = Schema.Struct({
	name: Schema.String,
	protocol: Schema.Number,
	legacy: Schema.Boolean,
})
export type ServerVersion = typeof ServerVersion.Type

export const ServerStatus = Schema.Struct({
	description: Schema.optionalKey(Schema.Union([Schema.String, Schema.ObjectKeyword])),
	players: Schema.optionalKey(ServerPlayers),
	version: Schema.optionalKey(ServerVersion),
	favicon: Schema.optionalKey(Schema.String),
	enforcesSecureChat: Schema.Boolean,
	ping: Schema.optionalKey(Schema.Number),
})
export type ServerStatus = typeof ServerStatus.Type

export const ServerStatusQuery = Schema.Struct({
	address: Schema.String,
	protocol_version: Schema.NullOr(Schema.Number),
	legacy: Schema.Boolean,
})
export type ServerStatusQuery = typeof ServerStatusQuery.Type

export const WorldSaveRef = Schema.Struct({
	id: Schema.String,
	/** The world's folder in `saves`. */
	world: Schema.String,
})
export type WorldSaveRef = typeof WorldSaveRef.Type

export const InstanceServerRef = Schema.Struct({
	id: Schema.String,
	index: Schema.Number,
})
export type InstanceServerRef = typeof InstanceServerRef.Type

export const WorldDisplayStatusUpdate = Schema.Struct({
	world_type: WorldType,
	/** A singleplayer world's folder or a server's address. */
	world_id: Schema.String,
	display_status: DisplayStatus,
})
export type WorldDisplayStatusUpdate = typeof WorldDisplayStatusUpdate.Type

export const WorldRename = Schema.Struct({
	name: Schema.String,
})
export type WorldRename = typeof WorldRename.Type

export const NewInstanceServer = Schema.Struct({
	name: Schema.String,
	address: Schema.String,
	pack_status: ServerPackStatus,
	project_id: Schema.NullOr(Schema.String),
	content_kind: Schema.NullOr(Schema.String),
})
export type NewInstanceServer = typeof NewInstanceServer.Type

export const ManagedInstanceServer = Schema.Struct({
	name: Schema.String,
	address: Schema.String,
})
export type ManagedInstanceServer = typeof ManagedInstanceServer.Type

export const InstanceServerUpdate = Schema.Struct({
	name: Schema.String,
	address: Schema.String,
	pack_status: ServerPackStatus,
})
export type InstanceServerUpdate = typeof InstanceServerUpdate.Type

export const InstanceServerDesync = Schema.Struct({
	server_id: Schema.String,
	mode: DesyncServerMode,
})
export type InstanceServerDesync = typeof InstanceServerDesync.Type

export const CategoryTag = Schema.Struct({
	name: Schema.String,
	project_type: Schema.String,
	header: Schema.String,
	icon: Schema.String,
})
export type CategoryTag = typeof CategoryTag.Type

export const LoaderTag = Schema.Struct({
	name: Schema.String,
	icon: Schema.String,
	supported_project_types: Schema.Array(Schema.String),
})
export type LoaderTag = typeof LoaderTag.Type

export const GameVersionTag = Schema.Struct({
	version: Schema.String,
	version_type: Schema.String,
	date: Schema.String,
	major: Schema.Boolean,
})
export type GameVersionTag = typeof GameVersionTag.Type

export const LoaderRef = Schema.Struct({
	loader: Schema.String,
})
export type LoaderRef = typeof LoaderRef.Type

export const LoaderVersion = Schema.Struct({
	id: Schema.String,
	url: Schema.String,
	stable: Schema.Boolean,
})
export type LoaderVersion = typeof LoaderVersion.Type

export const LoaderGameVersion = Schema.Struct({
	id: Schema.String,
	stable: Schema.Boolean,
	versionGroup: Schema.optionalKey(Schema.String),
	loaders: Schema.Array(LoaderVersion),
})
export type LoaderGameVersion = typeof LoaderGameVersion.Type

export const LoaderVersionGroup = Schema.Struct({
	id: Schema.String,
	loaders: Schema.Array(LoaderVersion),
})
export type LoaderVersionGroup = typeof LoaderVersionGroup.Type

export const LoaderManifest = Schema.Struct({
	gameVersions: Schema.Array(LoaderGameVersion),
	versionGroups: Schema.optionalKey(Schema.Array(LoaderVersionGroup)),
})
export type LoaderManifest = typeof LoaderManifest.Type

export const CacheKey = Schema.Struct({
	id: Schema.String,
})
export type CacheKey = typeof CacheKey.Type

export const CacheBehaviour = Schema.Literals([
	'stale_while_revalidate_skip_offline',
	'stale_while_revalidate',
	'must_revalidate',
	'bypass',
])
export type CacheBehaviour = typeof CacheBehaviour.Type

export const CacheKeys = Schema.Struct({
	ids: Schema.Array(Schema.String),
	cacheBehaviour: Schema.optionalKey(CacheBehaviour),
})
export type CacheKeys = typeof CacheKeys.Type

export const CacheRead = Schema.Struct({
	cacheBehaviour: Schema.optionalKey(CacheBehaviour),
})
export type CacheRead = typeof CacheRead.Type

export const CacheSearch = Schema.Struct({
	id: Schema.String,
	cacheBehaviour: Schema.optionalKey(CacheBehaviour),
})
export type CacheSearch = typeof CacheSearch.Type

export const CacheValueType = Schema.Literals([
	'project',
	'project_v3',
	'version',
	'version_v3',
	'user',
	'team',
	'organization',
	'file',
	'loader_manifest',
	'minecraft_manifest',
	'categories',
	'report_types',
	'loaders',
	'game_versions',
	'donation_platforms',
	'file_hash',
	'file_update',
	'search_results',
	'search_results_v3',
	'modpack_files',
	'embedded_content_metadata',
	'project_versions',
	'shared_instance_library',
])
export type CacheValueType = typeof CacheValueType.Type

export const ModrinthLicense = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	url: Schema.NullOr(Schema.String),
})
export type ModrinthLicense = typeof ModrinthLicense.Type

export const ModrinthSideType = Schema.Literals(['required', 'optional', 'unsupported', 'unknown'])
export type ModrinthSideType = typeof ModrinthSideType.Type

export const ModrinthDonationLink = Schema.Struct({
	id: Schema.String,
	platform: Schema.String,
	url: Schema.String,
})
export type ModrinthDonationLink = typeof ModrinthDonationLink.Type

export const ModrinthGalleryItem = Schema.Struct({
	url: Schema.String,
	raw_url: Schema.String,
	featured: Schema.Boolean,
	title: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	created: Schema.String,
	ordering: Schema.Number,
})
export type ModrinthGalleryItem = typeof ModrinthGalleryItem.Type

export const ModrinthProject = Schema.Struct({
	id: Schema.String,
	slug: Schema.NullOr(Schema.String),
	project_type: Schema.String,
	team: Schema.String,
	organization: Schema.NullOr(Schema.String),
	title: Schema.String,
	description: Schema.String,
	body: Schema.String,
	published: Schema.String,
	updated: Schema.String,
	approved: Schema.NullOr(Schema.String),
	status: Schema.String,
	license: ModrinthLicense,
	client_side: ModrinthSideType,
	server_side: ModrinthSideType,
	downloads: Schema.Number,
	followers: Schema.Number,
	categories: Schema.Array(Schema.String),
	additional_categories: Schema.Array(Schema.String),
	game_versions: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	icon_url: Schema.NullOr(Schema.String),
	raw_icon_url: Schema.NullOr(Schema.String),
	issues_url: Schema.NullOr(Schema.String),
	source_url: Schema.NullOr(Schema.String),
	wiki_url: Schema.NullOr(Schema.String),
	discord_url: Schema.NullOr(Schema.String),
	donation_urls: Schema.NullOr(Schema.Array(ModrinthDonationLink)),
	gallery: Schema.Array(ModrinthGalleryItem),
	color: Schema.NullOr(Schema.Number),
})
export type ModrinthProject = typeof ModrinthProject.Type

export type JsonValue =
	| number
	| string
	| boolean
	| ReadonlyArray<JsonValue>
	| { readonly [key: string]: JsonValue }
	| null
export const JsonValue: Schema.Codec<JsonValue> = Schema.NullOr(
	Schema.Union([
		Schema.Number,
		Schema.String,
		Schema.Boolean,
		Schema.Array(Schema.suspend(() => JsonValue)),
		Schema.Record(
			Schema.String,
			Schema.suspend(() => JsonValue),
		),
	]),
)

export const ModrinthProjectV3 = Schema.StructWithRest(
	Schema.Struct({
		id: Schema.String,
		slug: Schema.NullOr(Schema.String),
	}),
	[Schema.Record(Schema.String, JsonValue)],
)
export type ModrinthProjectV3 = typeof ModrinthProjectV3.Type

export const ModrinthFileType = Schema.Literals([
	'required-resource-pack',
	'optional-resource-pack',
	'sources-jar',
	'dev-jar',
	'javadoc-jar',
	'signature',
	'unknown',
])
export type ModrinthFileType = typeof ModrinthFileType.Type

export const ModrinthVersionFile = Schema.Struct({
	hashes: Schema.Record(Schema.String, Schema.String),
	url: Schema.String,
	filename: Schema.String,
	primary: Schema.Boolean,
	size: Schema.Number,
	file_type: Schema.NullOr(ModrinthFileType),
})
export type ModrinthVersionFile = typeof ModrinthVersionFile.Type

export const ModrinthDependencyType = Schema.Literals([
	'required',
	'optional',
	'incompatible',
	'embedded',
])
export type ModrinthDependencyType = typeof ModrinthDependencyType.Type

export const ModrinthDependency = Schema.Struct({
	version_id: Schema.NullOr(Schema.String),
	project_id: Schema.NullOr(Schema.String),
	file_name: Schema.NullOr(Schema.String),
	dependency_type: ModrinthDependencyType,
})
export type ModrinthDependency = typeof ModrinthDependency.Type

export const ModrinthVersion = Schema.Struct({
	id: Schema.String,
	project_id: Schema.String,
	author_id: Schema.String,
	featured: Schema.Boolean,
	name: Schema.String,
	version_number: Schema.String,
	changelog: Schema.NullOr(Schema.String),
	changelog_url: Schema.NullOr(Schema.String),
	date_published: Schema.String,
	downloads: Schema.Number,
	version_type: Schema.String,
	files: Schema.Array(ModrinthVersionFile),
	dependencies: Schema.Array(ModrinthDependency),
	game_versions: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
})
export type ModrinthVersion = typeof ModrinthVersion.Type

export const ModrinthUser = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	bio: Schema.NullOr(Schema.String),
	created: Schema.String,
	role: Schema.String,
	badges: Schema.Number,
})
export type ModrinthUser = typeof ModrinthUser.Type

export const ModrinthTeamMember = Schema.Struct({
	team_id: Schema.String,
	user: ModrinthUser,
	is_owner: Schema.Boolean,
	role: Schema.String,
	ordering: Schema.Number,
})
export type ModrinthTeamMember = typeof ModrinthTeamMember.Type

export const ModrinthOrganization = Schema.Struct({
	id: Schema.String,
	slug: Schema.String,
	name: Schema.String,
	team_id: Schema.String,
	description: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
	color: Schema.NullOr(Schema.Number),
	members: Schema.Array(ModrinthTeamMember),
})
export type ModrinthOrganization = typeof ModrinthOrganization.Type

export const ModrinthSearchEntry = Schema.Struct({
	project_id: Schema.String,
	project_type: Schema.String,
	slug: Schema.NullOr(Schema.String),
	author: Schema.String,
	title: Schema.String,
	description: Schema.String,
	categories: Schema.Array(Schema.String),
	display_categories: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	downloads: Schema.Number,
	follows: Schema.Number,
	icon_url: Schema.String,
	date_created: Schema.String,
	date_modified: Schema.String,
	latest_version: Schema.String,
	license: Schema.String,
	client_side: Schema.String,
	server_side: Schema.String,
	gallery: Schema.Array(Schema.String),
	featured_gallery: Schema.NullOr(Schema.String),
	color: Schema.NullOr(Schema.Number),
})
export type ModrinthSearchEntry = typeof ModrinthSearchEntry.Type

export const ModrinthSearchResult = Schema.Struct({
	hits: Schema.Array(ModrinthSearchEntry),
	offset: Schema.Number,
	limit: Schema.Number,
	total_hits: Schema.Number,
})
export type ModrinthSearchResult = typeof ModrinthSearchResult.Type

export const ModrinthSearchResults = Schema.Struct({
	search: Schema.String,
	result: ModrinthSearchResult,
})
export type ModrinthSearchResults = typeof ModrinthSearchResults.Type

export const ModrinthSearchResultV3 = Schema.Struct({
	hits: Schema.Array(JsonValue),
	page: Schema.Number,
	hits_per_page: Schema.Number,
	total_hits: Schema.Number,
})
export type ModrinthSearchResultV3 = typeof ModrinthSearchResultV3.Type

export const ModrinthSearchResultsV3 = Schema.Struct({
	search: Schema.String,
	result: ModrinthSearchResultV3,
})
export type ModrinthSearchResultsV3 = typeof ModrinthSearchResultsV3.Type

export const LogType = Schema.Literals(['InfoLog', 'CrashReport'])
export type LogType = typeof LogType.Type

export const CensoredString = Schema.String
export type CensoredString = typeof CensoredString.Type

export const Logs = Schema.Struct({
	log_type: LogType,
	filename: Schema.String,
	age: Schema.Number,
	output: Schema.NullOr(CensoredString),
})
export type Logs = typeof Logs.Type

export const LogListing = Schema.Struct({
	/** Leaves out each log's output. */
	clearContents: Schema.optionalKey(Schema.Boolean),
})
export type LogListing = typeof LogListing.Type

export const LogFileRef = Schema.Struct({
	id: Schema.String,
	log_type: LogType,
	filename: Schema.String,
})
export type LogFileRef = typeof LogFileRef.Type

export const ProcessMetadata = Schema.Struct({
	uuid: Schema.String,
	instance_id: Schema.String,
	instance_path: Schema.String,
	instance_name: Schema.String,
	start_time: Schema.String,
})
export type ProcessMetadata = typeof ProcessMetadata.Type

export const ProcessRef = Schema.Struct({
	uuid: Schema.String,
})
export type ProcessRef = typeof ProcessRef.Type

export const JavaVersion = Schema.Struct({
	parsed_version: Schema.Number,
	version: Schema.String,
	architecture: Schema.String,
	path: Schema.String,
})
export type JavaVersion = typeof JavaVersion.Type

export const JavaInstallsQuery = Schema.Struct({
	version: Schema.optionalKey(Schema.Number),
})
export type JavaInstallsQuery = typeof JavaInstallsQuery.Type

export const InstanceFileItem = Schema.Struct({
	name: Schema.String,
	type: Schema.Literals(['file', 'directory', 'symlink']),
	path: Schema.String,
	modified: Schema.Number,
	created: Schema.Number,
	size: Schema.NullOr(Schema.Number),
	count: Schema.NullOr(Schema.Number),
	readOnly: Schema.Boolean,
})
export type InstanceFileItem = typeof InstanceFileItem.Type

export const InstanceFilePath = Schema.Struct({
	path: Schema.String,
})
export type InstanceFilePath = typeof InstanceFilePath.Type

export const InstanceFileWrite = Schema.Struct({
	path: Schema.String,
	/** Refuses to replace a file already there. */
	create_only: Schema.Boolean,
})
export type InstanceFileWrite = typeof InstanceFileWrite.Type

export const InstanceFileMove = Schema.Struct({
	source: Schema.String,
	destination: Schema.String,
})
export type InstanceFileMove = typeof InstanceFileMove.Type

export const InstanceFileDelete = Schema.Struct({
	path: Schema.String,
	/** Deletes a folder that is not empty. */
	recursive: Schema.Boolean,
})
export type InstanceFileDelete = typeof InstanceFileDelete.Type

export const InstanceZipExtract = Schema.Struct({
	path: Schema.String,
	target: Schema.optionalKey(Schema.String),
	override_conflicts: Schema.Boolean,
	dry_run: Schema.Boolean,
})
export type InstanceZipExtract = typeof InstanceZipExtract.Type

export const ExtractDryRunResult = Schema.Struct({
	modpack_name: Schema.NullOr(Schema.String),
	conflicting_files: Schema.Array(Schema.String),
})
export type ExtractDryRunResult = typeof ExtractDryRunResult.Type

export const InstanceFileKind = Schema.Literals(['regular', 'directory', 'symlink', 'other'])
export type InstanceFileKind = typeof InstanceFileKind.Type

export const InstanceFileStat = Schema.Struct({
	name: Schema.String,
	/** From the instance's folder, with a leading `/`. */
	full_path: Schema.String,
	size_bytes: Schema.Number,
	type: InstanceFileKind,
	mtime: Schema.String,
	ctime: Schema.String,
})
export type InstanceFileStat = typeof InstanceFileStat.Type

export const InstanceZipRequest = Schema.Union([
	Schema.Struct({
		target_type: Schema.Literal('Directory'),
		path: Schema.String,
	}),
	Schema.Struct({
		target_type: Schema.Literal('ManyPaths'),
		parent: Schema.String,
		include: Schema.Array(Schema.String),
		target: Schema.String,
	}),
])
export type InstanceZipRequest = typeof InstanceZipRequest.Type

export const InstanceUploadRef = Schema.Struct({
	id: Schema.String,
	upload: Schema.String,
})
export type InstanceUploadRef = typeof InstanceUploadRef.Type

export const UploadScope = Schema.Literals(['content', 'files'])
export type UploadScope = typeof UploadScope.Type

export const InstanceUploadScope = Schema.Struct({
	scope: UploadScope,
})
export type InstanceUploadScope = typeof InstanceUploadScope.Type

export const InstanceUploadStatus = Schema.Literals([
	'active',
	'uploading',
	'finalizing',
	'cancelled',
	'finalized',
])
export type InstanceUploadStatus = typeof InstanceUploadStatus.Type

export const InstanceUpload = Schema.Struct({
	upload_id: Schema.String,
	status: InstanceUploadStatus,
	created_at: Schema.Number,
	updated_at: Schema.Number,
	last_upload_at: Schema.NullOr(Schema.Number),
	expires_at: Schema.Number,
	entry_count: Schema.Number,
	uploaded_byte_count: Schema.Number,
})
export type InstanceUpload = typeof InstanceUpload.Type

export const EditedInstanceIcon = Schema.Struct({
	config: IconConfig,
	/** The icon the editor drew, as an image. */
	image: Schema.Array(Schema.Number),
})
export type EditedInstanceIcon = typeof EditedInstanceIcon.Type

export const InstanceInstall = Schema.Struct({
	force: Schema.Boolean,
})
export type InstanceInstall = typeof InstanceInstall.Type

export const ContentUpdateSelection = Schema.Struct({
	project_path: Schema.String,
	version_id: Schema.String,
})
export type ContentUpdateSelection = typeof ContentUpdateSelection.Type

export const SharedVersionRef = Schema.Struct({
	id: Schema.String,
	version: Schema.Number,
})
export type SharedVersionRef = typeof SharedVersionRef.Type

export const SharedInstanceRef = Schema.Struct({
	id: Schema.String,
})
export type SharedInstanceRef = typeof SharedInstanceRef.Type

export const SharedInstanceInviteRef = Schema.Struct({
	id: Schema.String,
	invite_id: Schema.String,
})
export type SharedInstanceInviteRef = typeof SharedInstanceInviteRef.Type

export const SharedInstanceName = Schema.Struct({
	name: Schema.String,
})
export type SharedInstanceName = typeof SharedInstanceName.Type

export const SharedInstanceInstall = Schema.Struct({
	name: Schema.String,
	manager_id: Schema.NullOr(Schema.String),
	server_manager_name: Schema.NullOr(Schema.String),
	server_manager_icon_url: Schema.NullOr(Schema.String),
	instance_icon_url: Schema.NullOr(Schema.String),
	instance_icon_config: Schema.NullOr(IconConfig),
})
export type SharedInstanceInstall = typeof SharedInstanceInstall.Type

export const SharedHistoryKept = Schema.Struct({
	kept: Schema.NullOr(Schema.Number),
})
export type SharedHistoryKept = typeof SharedHistoryKept.Type

export const InstallJobQuery = Schema.Struct({
	include_finished: Schema.Boolean,
})
export type InstallJobQuery = typeof InstallJobQuery.Type

export const InstallJobRef = Schema.Struct({
	id: Schema.String,
})
export type InstallJobRef = typeof InstallJobRef.Type

export const InstallJobSupportDetails = Schema.Struct({
	details: Schema.String,
	finished_modified: Schema.NullOr(Schema.Number),
})
export type InstallJobSupportDetails = typeof InstallJobSupportDetails.Type

export const InstallJobSupportPaste = Schema.Struct({
	url: Schema.String,
	finished_modified: Schema.Number,
})
export type InstallJobSupportPaste = typeof InstallJobSupportPaste.Type

export const SharedInstanceUpdateDiffType = Schema.Literals([
	'added',
	'removed',
	'updated',
	'modpack_linked',
	'modpack_updated',
	'modpack_unlinked',
	'game_version_updated',
	'loader_updated',
	'config_files_updated',
])
export type SharedInstanceUpdateDiffType = typeof SharedInstanceUpdateDiffType.Type

export const SharedInstanceUpdateDiff = Schema.Struct({
	type: SharedInstanceUpdateDiffType,
	projectId: Schema.NullOr(Schema.String),
	projectName: Schema.NullOr(Schema.String),
	/** A file without a Modrinth project, by its name in its type's folder. */
	fileName: Schema.NullOr(Schema.String),
	currentVersionName: Schema.NullOr(Schema.String),
	newVersionName: Schema.NullOr(Schema.String),
	configFileCount: Schema.optionalKey(Schema.Number),
	configFileNames: Schema.optionalKey(Schema.Array(Schema.String)),
	/** A removal of something the owner had turned off, which members never ran. */
	disabled: Schema.optionalKey(Schema.Boolean),
})
export type SharedInstanceUpdateDiff = typeof SharedInstanceUpdateDiff.Type

export const SharedInstanceUpdatePreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	currentVersion: Schema.NullOr(Schema.Number),
	latestVersion: Schema.Number,
	updateAvailable: Schema.Boolean,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
})
export type SharedInstanceUpdatePreview = typeof SharedInstanceUpdatePreview.Type

export const SharedInstanceHistoryEntry = Schema.Struct({
	version: Schema.Number,
	/** When the push finished, in milliseconds since the Unix epoch. */
	created: Schema.Number,
	gameVersion: Schema.String,
	/**
	 * The share's loader name, such as `fabric`, or `vanilla` for a server without a client
	 * loader.
	 */
	loader: Schema.String,
	loaderVersion: Schema.String,
	/** Projects and files, not counting config files. */
	contentCount: Schema.Number,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
	/** Paths of the config files it changed, or of all it holds without a base. */
	configFiles: Schema.Array(Schema.String),
})
export type SharedInstanceHistoryEntry = typeof SharedInstanceHistoryEntry.Type

export const SharedInstanceExternalFilePreview = Schema.Struct({
	fileName: Schema.String,
	fileType: Schema.String,
})
export type SharedInstanceExternalFilePreview = typeof SharedInstanceExternalFilePreview.Type

export const SharedInstanceInstallPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	version: Schema.Number,
	name: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	gameVersion: Schema.String,
	loader: ModLoader,
	modCount: Schema.Number,
	externalFileCount: Schema.Number,
	modpackVersionId: Schema.NullOr(Schema.String),
	contentVersionIds: Schema.Array(Schema.String),
	externalFiles: Schema.Array(SharedInstanceExternalFilePreview),
	removedFiles: Schema.Array(RemovedFile),
})
export type SharedInstanceInstallPreview = typeof SharedInstanceInstallPreview.Type

export const SharedInstanceInviteCreator = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar: Schema.NullOr(Schema.String),
})
export type SharedInstanceInviteCreator = typeof SharedInstanceInviteCreator.Type

export const SharedInstanceInviteInstallPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	inviter: Schema.NullOr(SharedInstanceInviteCreator),
	managerId: Schema.NullOr(Schema.String),
	serverManagerName: Schema.NullOr(Schema.String),
	serverManagerIconUrl: Schema.NullOr(Schema.String),
	instanceIconUrl: Schema.NullOr(Schema.String),
	instanceIconConfig: Schema.NullOr(IconConfig),
	preview: SharedInstanceInstallPreview,
})
export type SharedInstanceInviteInstallPreview = typeof SharedInstanceInviteInstallPreview.Type

export const SharedHistorySettings = Schema.Struct({
	kept: Schema.NullOr(Schema.Number),
	entries: Schema.Record(Schema.String, Schema.Number),
})
export type SharedHistorySettings = typeof SharedHistorySettings.Type

export const InstanceUpdate = Schema.Struct({
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
	game_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
	loader: Schema.optionalKey(Schema.NullOr(ModLoader)),
	loader_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
	link: Schema.optionalKey(Schema.NullOr(InstanceLink)),
	update_channel: Schema.optionalKey(Schema.NullOr(ReleaseChannel)),
	java_path: Schema.optionalKey(Schema.NullOr(Schema.String)),
	extra_launch_args: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
	custom_env_vars: Schema.optionalKey(
		Schema.NullOr(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
	),
	memory: Schema.optionalKey(Schema.NullOr(MemorySettings)),
	force_fullscreen: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
	game_resolution: Schema.optionalKey(Schema.NullOr(WindowSize)),
	hooks: Schema.optionalKey(Schema.NullOr(Hooks)),
	sandbox: Schema.optionalKey(Schema.NullOr(SandboxOverrides)),
	visible_tabs: Schema.optionalKey(Schema.NullOr(InstanceTabVisibility)),
})
export type InstanceUpdate = typeof InstanceUpdate.Type

export const FileMetadata = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.String,
})
export type FileMetadata = typeof FileMetadata.Type

export const ProjectType = Schema.Literals([
	'mod',
	'datapack',
	'resourcepack',
	'shaderpack',
	'plugin',
])
export type ProjectType = typeof ProjectType.Type

export const ContentSourceKind = Schema.Literals([
	'local',
	'modrinth_modpack',
	'server_project',
	'modrinth_hosting',
	'imported_modpack',
	'shared_instance',
])
export type ContentSourceKind = typeof ContentSourceKind.Type

export const ContentFile = Schema.Struct({
	hash: Schema.String,
	file_name: Schema.String,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	size: Schema.Number,
	metadata: Schema.NullOr(FileMetadata),
	update_version_id: Schema.NullOr(Schema.String),
	project_type: ProjectType,
	source_kind: Schema.NullOr(ContentSourceKind),
})
export type ContentFile = typeof ContentFile.Type

export const ContentItemProject = Schema.Struct({
	id: Schema.String,
	slug: Schema.NullOr(Schema.String),
	title: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
	license: ModrinthLicense,
	categories: Schema.Array(Schema.String),
	additional_categories: Schema.Array(Schema.String),
})
export type ContentItemProject = typeof ContentItemProject.Type

export const ContentItemVersion = Schema.Struct({
	id: Schema.String,
	version_number: Schema.String,
	file_name: Schema.String,
	date_published: Schema.NullOr(Schema.String),
})
export type ContentItemVersion = typeof ContentItemVersion.Type

export const VersionEnvironment = Schema.Literals([
	'client_and_server',
	'client_only',
	'client_only_server_optional',
	'singleplayer_only',
	'server_only',
	'server_only_client_optional',
	'dedicated_server_only',
	'client_or_server',
	'client_or_server_prefers_both',
	'unknown',
])
export type VersionEnvironment = typeof VersionEnvironment.Type

export const OwnerType = Schema.Literals(['user', 'organization'])
export type OwnerType = typeof OwnerType.Type

export const ContentItemOwner = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	type: OwnerType,
})
export type ContentItemOwner = typeof ContentItemOwner.Type

export const EmbeddedContentMetadata = Schema.Struct({
	name: Schema.NullOr(Schema.String),
	version: Schema.NullOr(Schema.String),
	icon_path: Schema.NullOr(Schema.String),
})
export type EmbeddedContentMetadata = typeof EmbeddedContentMetadata.Type

export const SyncedPackInfo = Schema.Struct({
	id: Schema.String,
	instance_ids: Schema.Array(Schema.String),
	update_pending: Schema.Boolean,
})
export type SyncedPackInfo = typeof SyncedPackInfo.Type

export const ServerSides = Schema.Struct({
	/** Off for the server alone: its file is `.disabled`, and players still get it. */
	disabled_server: Schema.Boolean,
	/** Off for players: the server runs it, and its share leaves it out. */
	disabled_player: Schema.Boolean,
	/** Someone set the sides by hand. */
	sides_unlocked: Schema.Boolean,
	/** A client-only file of the pack someone turned on for the server. */
	server_override: Schema.Boolean,
	/** False for a client-only file of the pack, which is never on the server's disk. */
	installed: Schema.Boolean,
})
export type ServerSides = typeof ServerSides.Type

export const ContentItem = Schema.Struct({
	file_name: Schema.String,
	file_path: Schema.String,
	id: Schema.String,
	size: Schema.Number,
	enabled: Schema.Boolean,
	locked: Schema.Boolean,
	project_type: ProjectType,
	project: Schema.NullOr(ContentItemProject),
	version: Schema.NullOr(ContentItemVersion),
	environment: Schema.NullOr(VersionEnvironment),
	owner: Schema.NullOr(ContentItemOwner),
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	date_added: Schema.NullOr(Schema.String),
	source_kind: Schema.NullOr(ContentSourceKind),
	embedded_metadata: Schema.NullOr(EmbeddedContentMetadata),
	synced_pack: Schema.optionalKey(Schema.NullOr(SyncedPackInfo)),
	/** Where the addon runs, on a server engine. */
	server: Schema.optionalKey(Schema.NullOr(ServerSides)),
})
export type ContentItem = typeof ContentItem.Type

export const LinkedModpackInfo = Schema.Struct({
	project: ModrinthProject,
	version: Schema.NullOr(ModrinthVersion),
	owner: Schema.NullOr(ContentItemOwner),
	has_update: Schema.Boolean,
	update_version_id: Schema.NullOr(Schema.String),
	update_version: Schema.NullOr(ModrinthVersion),
})
export type LinkedModpackInfo = typeof LinkedModpackInfo.Type

export const InstanceInstallCandidate = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	icon_path: Schema.NullOr(Schema.String),
	game_version: Schema.String,
	loader: ModLoader,
	update_channel: ReleaseChannel,
	installed: Schema.Boolean,
	compatible: Schema.Boolean,
})
export type InstanceInstallCandidate = typeof InstanceInstallCandidate.Type

export const InstanceInstallTarget = Schema.Struct({
	game_version: Schema.String,
	loader: Schema.String,
})
export type InstanceInstallTarget = typeof InstanceInstallTarget.Type

export const InstallCandidatesQuery = Schema.Struct({
	project_id: Schema.String,
	project_type: ProjectType,
	targets: Schema.Array(InstanceInstallTarget),
})
export type InstallCandidatesQuery = typeof InstallCandidatesQuery.Type

export const DependencyContentQuery = Schema.Struct({
	dependencies: Schema.Array(ModrinthDependency),
	cacheBehaviour: Schema.optionalKey(CacheBehaviour),
})
export type DependencyContentQuery = typeof DependencyContentQuery.Type

export const ProjectIdQuery = Schema.Struct({
	project_id: Schema.String,
})
export type ProjectIdQuery = typeof ProjectIdQuery.Type

export const DownloadReason = Schema.Literals(['standalone', 'dependency', 'modpack', 'update'])
export type DownloadReason = typeof DownloadReason.Type

export const NewProject = Schema.Struct({
	version_id: Schema.String,
	reason: DownloadReason,
	dependent_on_version_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type NewProject = typeof NewProject.Type

export const ContentType = Schema.Literals([
	'mod',
	'plugin',
	'datapack',
	'resourcepack',
	'shader',
	'modpack',
])
export type ContentType = typeof ContentType.Type

export const ResolutionPreferences = Schema.Struct({
	game_versions: Schema.optionalKey(Schema.Array(Schema.String)),
	loaders: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ResolutionPreferences = typeof ResolutionPreferences.Type

export const InstallProjectWithDependenciesRequest = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	content_type: ContentType,
	selected: Schema.optionalKey(ResolutionPreferences),
})
export type InstallProjectWithDependenciesRequest =
	typeof InstallProjectWithDependenciesRequest.Type

export const ResolvedContent = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.String,
	dependent_on_version_id: Schema.NullOr(Schema.String),
})
export type ResolvedContent = typeof ResolvedContent.Type

export const SkippedReason = Schema.Literals([
	'already_installed',
	'duplicate_project',
	'conflicting_dependency',
	'no_compatible_version',
	'missing_version',
	'quilt_fabric_api',
])
export type SkippedReason = typeof SkippedReason.Type

export const SkippedContent = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.NullOr(Schema.String),
	dependent_on_version_id: Schema.NullOr(Schema.String),
	reason: SkippedReason,
})
export type SkippedContent = typeof SkippedContent.Type

export const ResolveContentPlan = Schema.Struct({
	primary: ResolvedContent,
	dependencies: Schema.Array(ResolvedContent),
	skipped: Schema.Array(SkippedContent),
})
export type ResolveContentPlan = typeof ResolveContentPlan.Type

export const ProjectPath = Schema.Struct({
	project_path: Schema.String,
})
export type ProjectPath = typeof ProjectPath.Type

export const ProjectVersionSwitch = Schema.Struct({
	project_path: Schema.String,
	version_id: Schema.String,
})
export type ProjectVersionSwitch = typeof ProjectVersionSwitch.Type

export const ProjectToggle = Schema.Struct({
	project_path: Schema.String,
	/** Flips the current state when absent. */
	desired_enabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
})
export type ProjectToggle = typeof ProjectToggle.Type

export const ProjectLock = Schema.Struct({
	project_path: Schema.String,
	locked: Schema.Boolean,
})
export type ProjectLock = typeof ProjectLock.Type

export const ModpackProject = Schema.Struct({
	project_id: Schema.String,
	version_id: Schema.String,
})
export type ModpackProject = typeof ModpackProject.Type

export const ModpackVersion = Schema.Struct({
	version_id: Schema.String,
})
export type ModpackVersion = typeof ModpackVersion.Type

export const ExportCandidatesQuery = Schema.Struct({
	parent: Schema.optionalKey(Schema.String),
})
export type ExportCandidatesQuery = typeof ExportCandidatesQuery.Type

export const PackExportCandidateType = Schema.Literals(['directory', 'file'])
export type PackExportCandidateType = typeof PackExportCandidateType.Type

export const PackExportCandidate = Schema.Struct({
	path: Schema.String,
	type: PackExportCandidateType,
	size: Schema.optionalKey(Schema.Number),
	modified: Schema.optionalKey(Schema.Number),
	count: Schema.optionalKey(Schema.Number),
	disabled: Schema.Boolean,
	defaultSelected: Schema.Boolean,
})
export type PackExportCandidate = typeof PackExportCandidate.Type

export const ContentSide = Schema.Literals(['server', 'player'])
export type ContentSide = typeof ContentSide.Type

export const SideChange = Schema.Struct({
	project_path: Schema.String,
	side: ContentSide,
	enabled: Schema.Boolean,
})
export type SideChange = typeof SideChange.Type

export const SidesUnlocked = Schema.Struct({
	project_path: Schema.String,
	unlocked: Schema.Boolean,
})
export type SidesUnlocked = typeof SidesUnlocked.Type

export const SharedInstanceJoinType = Schema.Literals(['owner', 'invite', 'link'])
export type SharedInstanceJoinType = typeof SharedInstanceJoinType.Type

export const SharedInstanceUser = Schema.Struct({
	id: Schema.String,
	joined_at: Schema.NullOr(Schema.String),
	join_type: SharedInstanceJoinType,
	last_played: Schema.NullOr(Schema.String),
})
export type SharedInstanceUser = typeof SharedInstanceUser.Type

export const SharedInstanceUsers = Schema.Struct({
	user_ids: Schema.Array(Schema.String),
	users: Schema.Array(SharedInstanceUser),
	tokens: Schema.Number,
})
export type SharedInstanceUsers = typeof SharedInstanceUsers.Type

export const SharedUsersRemoval = Schema.Struct({
	user_ids: Schema.Array(Schema.String),
	has_pending_recipients: Schema.Boolean,
})
export type SharedUsersRemoval = typeof SharedUsersRemoval.Type

export const SharedInstanceInvite = Schema.Struct({
	id: Schema.String,
	expiration: Schema.String,
	maxUses: Schema.Number,
	uses: Schema.Number,
})
export type SharedInstanceInvite = typeof SharedInstanceInvite.Type

export const SharedInstanceInviteLink = Schema.Struct({
	inviteId: Schema.String,
	expiresAt: Schema.String,
	maxUses: Schema.Number,
})
export type SharedInstanceInviteLink = typeof SharedInstanceInviteLink.Type

export const NewSharedInviteLink = Schema.Struct({
	max_age_seconds: Schema.NullOr(Schema.Number),
	max_uses: Schema.NullOr(Schema.Number),
	/** The link this one replaces, deleted once it exists. */
	replace_invite_id: Schema.NullOr(Schema.String),
})
export type NewSharedInviteLink = typeof NewSharedInviteLink.Type

export const SharedInstancePublishFile = Schema.Struct({
	path: Schema.String,
	size: Schema.Number,
	/** In the instance, but a share cannot carry it (see `sharing_client::rules`). */
	blocked: Schema.Boolean,
	/** The share's latest version carries it. */
	shared: Schema.Boolean,
})
export type SharedInstancePublishFile = typeof SharedInstancePublishFile.Type

export const SharedInstancePublishPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	latestVersion: Schema.Number,
	diffs: Schema.Array(SharedInstanceUpdateDiff),
	files: Schema.Array(SharedInstancePublishFile),
})
export type SharedInstancePublishPreview = typeof SharedInstancePublishPreview.Type

export const SharedInstanceRelinkBlocker = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('not_owner'),
	}),
	Schema.Struct({
		type: Schema.Literal('server_managed'),
	}),
	Schema.Struct({
		type: Schema.Literal('already_linked'),
		instanceId: Schema.String,
		instanceName: Schema.String,
	}),
])
export type SharedInstanceRelinkBlocker = typeof SharedInstanceRelinkBlocker.Type

export const SharedInstanceRelinkPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	name: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	version: Schema.Number,
	gameVersion: Schema.String,
	loader: ModLoader,
	gameVersionMismatch: Schema.Boolean,
	loaderMismatch: Schema.Boolean,
	blocker: Schema.NullOr(SharedInstanceRelinkBlocker),
})
export type SharedInstanceRelinkPreview = typeof SharedInstanceRelinkPreview.Type

export const SharedInstanceRelinkQuery = Schema.Struct({
	input: Schema.String,
})
export type SharedInstanceRelinkQuery = typeof SharedInstanceRelinkQuery.Type

export const SharedInstanceRelink = Schema.Struct({
	shared_instance_id: Schema.String,
})
export type SharedInstanceRelink = typeof SharedInstanceRelink.Type

export const CachedSharedInstanceSummary = Schema.Struct({
	shared_instance_id: Schema.String,
	role: SharedInstanceRole,
	manager_id: Schema.NullOr(Schema.String),
	name: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
	game_version: Schema.String,
	loader: ModLoader,
})
export type CachedSharedInstanceSummary = typeof CachedSharedInstanceSummary.Type

export const instances = {
	ListInstances: endpoint('GET', '/instances', {
		auth: 'session',
		response: Schema.Array(GameInstance),
	}),
	GetInstances: endpoint('GET', '/instances/many', {
		auth: 'session',
		query: InstanceIds,
		response: Schema.Array(GameInstance),
	}),
	GetInstance: endpoint('GET', '/instances/{id}', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.NullOr(GameInstance),
	}),
	RemoveInstance: endpoint('DELETE', '/instances/{id}', { auth: 'session', params: InstanceRef }),
	EditInstance: endpoint('PATCH', '/instances/{id}', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceUpdate,
	}),
	KillInstance: endpoint('POST', '/instances/{id}/kill', { auth: 'session', params: InstanceRef }),
	GetRecommendedJavaVersion: endpoint('GET', '/instances/{id}/java', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Number,
	}),
}

export const loadingBars = {
	ListLoadingBars: endpoint('GET', '/loading-bars', {
		auth: 'session',
		response: Schema.Record(Schema.String, LoadingBar),
	}),
}

export const worlds = {
	GetServerStatus: endpoint('GET', '/server-status', {
		auth: 'session',
		query: ServerStatusQuery,
		response: ServerStatus,
	}),
	SetWorldDisplayStatus: endpoint('PUT', '/instances/{id}/worlds/display-status', {
		auth: 'session',
		params: InstanceRef,
		body: WorldDisplayStatusUpdate,
	}),
	GetInstanceProtocolVersion: endpoint('GET', '/instances/{id}/protocol-version', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.NullOr(ProtocolVersion),
	}),
	GetSingleplayerWorld: endpoint('GET', '/instances/{id}/saves/{world}', {
		auth: 'session',
		params: WorldSaveRef,
		response: World,
	}),
	DeleteWorld: endpoint('DELETE', '/instances/{id}/saves/{world}', {
		auth: 'session',
		params: WorldSaveRef,
	}),
	RenameWorld: endpoint('PUT', '/instances/{id}/saves/{world}/name', {
		auth: 'session',
		params: WorldSaveRef,
		body: WorldRename,
	}),
	ResetWorldIcon: endpoint('DELETE', '/instances/{id}/saves/{world}/icon', {
		auth: 'session',
		params: WorldSaveRef,
	}),
	BackupWorld: endpoint('POST', '/instances/{id}/saves/{world}/backups', {
		auth: 'session',
		params: WorldSaveRef,
		response: Schema.Number,
	}),
	AddInstanceServer: endpoint('POST', '/instances/{id}/servers', {
		auth: 'session',
		params: InstanceRef,
		body: NewInstanceServer,
		response: Schema.Number,
	}),
	EnsureManagedInstanceServer: endpoint('PUT', '/instances/{id}/servers/managed', {
		auth: 'session',
		params: InstanceRef,
		body: ManagedInstanceServer,
	}),
	DesyncInstanceServer: endpoint('POST', '/instances/{id}/servers/desync', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceServerDesync,
	}),
	EditInstanceServer: endpoint('PUT', '/instances/{id}/servers/{index}', {
		auth: 'session',
		params: InstanceServerRef,
		body: InstanceServerUpdate,
	}),
	RemoveInstanceServer: endpoint('DELETE', '/instances/{id}/servers/{index}', {
		auth: 'session',
		params: InstanceServerRef,
	}),
}

export const contentStore = {
	GetStoreUsage: endpoint('GET', '/content-store/usage', { auth: 'session', response: StoreUsage }),
	CleanStore: endpoint('POST', '/content-store/cleanup', {
		auth: 'session',
		response: Schema.Number,
	}),
	SetStoreCacheLimit: endpoint('PUT', '/content-store/cache-limit', {
		auth: 'session',
		body: Schema.Number,
	}),
}

export const tags = {
	GetCategoryTags: endpoint('GET', '/tags/categories', {
		auth: 'session',
		response: Schema.Array(CategoryTag),
	}),
	GetLoaderTags: endpoint('GET', '/tags/loaders', {
		auth: 'session',
		response: Schema.Array(LoaderTag),
	}),
	GetGameVersionTags: endpoint('GET', '/tags/game-versions', {
		auth: 'session',
		response: Schema.Array(GameVersionTag),
	}),
}

export const metadata = {
	GetLoaderManifest: endpoint('GET', '/metadata/loaders/{loader}', {
		auth: 'session',
		params: LoaderRef,
		response: LoaderManifest,
	}),
}

export const cache = {
	GetCachedProject: endpoint('GET', '/cache/projects/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(ModrinthProject),
	}),
	GetCachedProjects: endpoint('POST', '/cache/projects', {
		auth: 'session',
		body: CacheKeys,
		response: Schema.Array(ModrinthProject),
	}),
	GetCachedProjectVersions: endpoint('GET', '/cache/projects/{id}/versions', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(Schema.Array(ModrinthVersion)),
	}),
	GetCachedProjectV3: endpoint('GET', '/cache/v3/projects/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(ModrinthProjectV3),
	}),
	GetCachedProjectsV3: endpoint('POST', '/cache/v3/projects', {
		auth: 'session',
		body: CacheKeys,
		response: Schema.Array(ModrinthProjectV3),
	}),
	GetCachedVersion: endpoint('GET', '/cache/versions/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(ModrinthVersion),
	}),
	GetCachedVersions: endpoint('POST', '/cache/versions', {
		auth: 'session',
		body: CacheKeys,
		response: Schema.Array(ModrinthVersion),
	}),
	GetCachedUser: endpoint('GET', '/cache/users/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(ModrinthUser),
	}),
	GetCachedUsers: endpoint('POST', '/cache/users', {
		auth: 'session',
		body: CacheKeys,
		response: Schema.Array(ModrinthUser),
	}),
	GetCachedTeam: endpoint('GET', '/cache/teams/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(Schema.Array(ModrinthTeamMember)),
	}),
	GetCachedOrganization: endpoint('GET', '/cache/organizations/{id}', {
		auth: 'session',
		params: CacheKey,
		query: CacheRead,
		response: Schema.NullOr(ModrinthOrganization),
	}),
	GetCachedSearchResults: endpoint('GET', '/cache/search', {
		auth: 'session',
		query: CacheSearch,
		response: Schema.NullOr(ModrinthSearchResults),
	}),
	GetCachedSearchResultsV3: endpoint('GET', '/cache/v3/search', {
		auth: 'session',
		query: CacheSearch,
		response: Schema.NullOr(ModrinthSearchResultsV3),
	}),
	PurgeCache: endpoint('POST', '/cache/purge', {
		auth: 'session',
		body: Schema.Array(CacheValueType),
	}),
}

export const logs = {
	ListInstanceLogs: endpoint('GET', '/instances/{id}/logs', {
		auth: 'session',
		params: InstanceRef,
		query: LogListing,
		response: Schema.Array(Logs),
		untimed: true,
	}),
	GetInstanceLogOutput: endpoint('GET', '/instances/{id}/logs/{log_type}/{filename}', {
		auth: 'session',
		params: LogFileRef,
		response: CensoredString,
		untimed: true,
	}),
	DeleteInstanceLog: endpoint('DELETE', '/instances/{id}/logs/{log_type}/{filename}', {
		auth: 'session',
		params: LogFileRef,
	}),
	GetLiveLog: endpoint('GET', '/instances/{id}/live-log', {
		auth: 'session',
		params: InstanceRef,
		response: CensoredString,
	}),
	ClearLiveLog: endpoint('DELETE', '/instances/{id}/live-log', {
		auth: 'session',
		params: InstanceRef,
	}),
}

export const processes = {
	ListProcesses: endpoint('GET', '/processes', {
		auth: 'session',
		response: Schema.Array(ProcessMetadata),
	}),
	ListInstanceProcesses: endpoint('GET', '/instances/{id}/processes', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Array(ProcessMetadata),
	}),
	KillProcess: endpoint('POST', '/processes/{uuid}/kill', { auth: 'session', params: ProcessRef }),
}

export const java = {
	GetJavaVersions: endpoint('GET', '/java/versions', {
		auth: 'session',
		response: Schema.Record(Schema.Number, JavaVersion),
	}),
	SetJavaVersion: endpoint('PUT', '/java/versions', { auth: 'session', body: JavaVersion }),
	FindJavaInstalls: endpoint('GET', '/java/installs', {
		auth: 'session',
		query: JavaInstallsQuery,
		response: Schema.Array(JavaVersion),
	}),
	InstallJava: endpoint('POST', '/java/installs', {
		auth: 'session',
		body: Schema.Number,
		response: Schema.String,
	}),
	GetSystemMemory: endpoint('GET', '/system/memory', { auth: 'session', response: Schema.Number }),
}

export const instanceFiles = {
	ListInstanceFiles: endpoint('GET', '/instances/{id}/files', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFilePath,
		response: Schema.Array(InstanceFileItem),
	}),
	ReadInstanceFile: endpoint('GET', '/instances/{id}/files/content', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFilePath,
		response: Stream,
		untimed: true,
	}),
	WriteInstanceFile: endpoint('PUT', '/instances/{id}/files/content', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFileWrite,
		body: Raw,
	}),
	CreateInstanceDirectory: endpoint('POST', '/instances/{id}/files/directories', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFilePath,
	}),
	MoveInstanceFile: endpoint('POST', '/instances/{id}/files/move', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceFileMove,
	}),
	DeleteInstanceFile: endpoint('DELETE', '/instances/{id}/files', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFileDelete,
	}),
	ExtractInstanceZip: endpoint('POST', '/instances/{id}/files/extract', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceZipExtract,
		response: Schema.NullOr(ExtractDryRunResult),
		untimed: true,
	}),
	StatInstanceFile: endpoint('GET', '/instances/{id}/files/stat', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceFilePath,
		response: InstanceFileStat,
	}),
	ZipInstanceFiles: endpoint('POST', '/instances/{id}/files/zip', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceZipRequest,
		untimed: true,
	}),
	OpenInstanceUpload: endpoint('POST', '/instances/{id}/uploads', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceUploadScope,
		response: InstanceUpload,
	}),
	GetInstanceUpload: endpoint('GET', '/instances/{id}/uploads', {
		auth: 'session',
		params: InstanceRef,
		query: InstanceUploadScope,
		response: Schema.NullOr(InstanceUpload),
	}),
	AddInstanceUploadFile: endpoint('POST', '/instances/{id}/uploads/{upload}/files', {
		auth: 'session',
		params: InstanceUploadRef,
		query: InstanceFilePath,
		body: Stream,
		response: InstanceUpload,
	}),
	FinalizeInstanceUpload: endpoint('POST', '/instances/{id}/uploads/{upload}/finalize', {
		auth: 'session',
		params: InstanceUploadRef,
		response: InstanceUpload,
		untimed: true,
	}),
	CancelInstanceUpload: endpoint('DELETE', '/instances/{id}/uploads/{upload}', {
		auth: 'session',
		params: InstanceUploadRef,
		response: InstanceUpload,
	}),
	GetInstanceIcon: endpoint('GET', '/instances/{id}/icon', {
		auth: 'session',
		params: InstanceRef,
		response: Raw,
	}),
	SetInstanceIcon: endpoint('PUT', '/instances/{id}/icon', {
		auth: 'session',
		params: InstanceRef,
		body: Raw,
	}),
	SetEditedInstanceIcon: endpoint('PUT', '/instances/{id}/icon/edited', {
		auth: 'session',
		params: InstanceRef,
		body: EditedInstanceIcon,
	}),
	RemoveInstanceIcon: endpoint('DELETE', '/instances/{id}/icon', {
		auth: 'session',
		params: InstanceRef,
	}),
}

export const installs = {
	InstallInstance: endpoint('POST', '/instances/{id}/install', {
		auth: 'session',
		params: InstanceRef,
		body: InstanceInstall,
		response: InstallJobSnapshot,
	}),
	DuplicateInstance: endpoint('POST', '/instances/{id}/duplicate', {
		auth: 'session',
		params: InstanceRef,
		response: InstallJobSnapshot,
	}),
	UpdateInstanceContent: endpoint('POST', '/instances/{id}/content-updates', {
		auth: 'session',
		params: InstanceRef,
		body: Schema.Array(ContentUpdateSelection),
		response: InstallJobSnapshot,
		untimed: true,
	}),
	GetSharedInstanceUpdatePreview: endpoint('GET', '/instances/{id}/shared/update-preview', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.NullOr(SharedInstanceUpdatePreview),
	}),
	UpdateSharedInstance: endpoint('POST', '/instances/{id}/shared/update', {
		auth: 'session',
		params: InstanceRef,
		response: InstallJobSnapshot,
	}),
	GetSharedInstanceHistory: endpoint('GET', '/instances/{id}/shared/history', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Array(SharedInstanceHistoryEntry),
	}),
	RestoreSharedInstanceVersion: endpoint(
		'POST',
		'/instances/{id}/shared/history/{version}/restore',
		{ auth: 'session', params: SharedVersionRef, response: InstallJobSnapshot, untimed: true },
	),
	DeleteSharedInstanceVersion: endpoint('DELETE', '/instances/{id}/shared/history/{version}', {
		auth: 'session',
		params: SharedVersionRef,
	}),
	GetSharedInstanceInstallPreview: endpoint('GET', '/shared-instances/{id}/install-preview', {
		auth: 'session',
		params: SharedInstanceRef,
		query: SharedInstanceName,
		response: SharedInstanceInstallPreview,
	}),
	InstallSharedInstance: endpoint('POST', '/shared-instances/{id}/install', {
		auth: 'session',
		params: SharedInstanceRef,
		body: SharedInstanceInstall,
		response: InstallJobSnapshot,
	}),
	AcceptSharedInstanceInvite: endpoint(
		'POST',
		'/shared-instances/{id}/invites/{invite_id}/accept',
		{ auth: 'session', params: SharedInstanceInviteRef },
	),
	AcceptPendingSharedInstanceInvite: endpoint('POST', '/shared-instances/{id}/accept', {
		auth: 'session',
		params: SharedInstanceRef,
	}),
	GetSharedInstanceInvitePreview: endpoint('GET', '/shared-instance-invites/{id}/install-preview', {
		auth: 'session',
		params: SharedInstanceRef,
		response: SharedInstanceInviteInstallPreview,
	}),
	GetSharedHistorySettings: endpoint('GET', '/shared-history', {
		auth: 'session',
		response: SharedHistorySettings,
	}),
	SetSharedHistoryKept: endpoint('PUT', '/shared-history/kept', {
		auth: 'session',
		body: SharedHistoryKept,
		response: SharedHistorySettings,
	}),
	ListInstallJobs: endpoint('GET', '/install-jobs', {
		auth: 'session',
		query: InstallJobQuery,
		response: Schema.Array(InstallJobSnapshot),
	}),
	GetInstallJob: endpoint('GET', '/install-jobs/{id}', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSnapshot,
	}),
	RetryInstallJob: endpoint('POST', '/install-jobs/{id}/retry', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSnapshot,
	}),
	PauseInstallJob: endpoint('POST', '/install-jobs/{id}/pause', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSnapshot,
	}),
	ResumeInstallJob: endpoint('POST', '/install-jobs/{id}/resume', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSnapshot,
	}),
	CancelInstallJob: endpoint('POST', '/install-jobs/{id}/cancel', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSnapshot,
	}),
	DismissInstallJob: endpoint('DELETE', '/install-jobs/{id}', {
		auth: 'session',
		params: InstallJobRef,
	}),
	GetInstallJobSupportDetails: endpoint('GET', '/install-jobs/{id}/support-details', {
		auth: 'session',
		params: InstallJobRef,
		response: InstallJobSupportDetails,
	}),
	GetInstallJobSupportPasteUrl: endpoint('GET', '/install-jobs/{id}/support-paste-url', {
		auth: 'session',
		params: InstallJobRef,
		response: Schema.NullOr(Schema.String),
	}),
	SetInstallJobSupportPasteUrl: endpoint('PUT', '/install-jobs/{id}/support-paste-url', {
		auth: 'session',
		params: InstallJobRef,
		body: InstallJobSupportPaste,
	}),
}

export const instanceContent = {
	ListInstanceProjects: endpoint('GET', '/instances/{id}/projects', {
		auth: 'session',
		params: InstanceRef,
		query: CacheRead,
		response: Schema.Record(Schema.String, ContentFile),
	}),
	ListInstalledProjectIds: endpoint('GET', '/instances/{id}/projects/ids', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Array(Schema.String),
	}),
	CheckProjectInstalled: endpoint('GET', '/instances/{id}/projects/installed', {
		auth: 'session',
		params: InstanceRef,
		query: ProjectIdQuery,
		response: Schema.Boolean,
	}),
	ListInstallCandidates: endpoint('POST', '/install-candidates', {
		auth: 'session',
		body: InstallCandidatesQuery,
		response: Schema.Array(InstanceInstallCandidate),
	}),
	ListContentItems: endpoint('GET', '/instances/{id}/content', {
		auth: 'session',
		params: InstanceRef,
		query: CacheRead,
		response: Schema.Array(ContentItem),
	}),
	RefreshContentUpdates: endpoint('POST', '/instances/{id}/content/refresh-updates', {
		auth: 'session',
		params: InstanceRef,
	}),
	SyncContentFiles: endpoint('POST', '/instances/{id}/content/sync', {
		auth: 'session',
		params: InstanceRef,
	}),
	ListDependencyContentItems: endpoint('POST', '/content-items/dependencies', {
		auth: 'session',
		body: DependencyContentQuery,
		response: Schema.Array(ContentItem),
	}),
	GetLinkedModpack: endpoint('GET', '/instances/{id}/modpack', {
		auth: 'session',
		params: InstanceRef,
		query: CacheRead,
		response: Schema.NullOr(LinkedModpackInfo),
		untimed: true,
	}),
	ListLinkedModpackContent: endpoint('GET', '/instances/{id}/modpack/content', {
		auth: 'session',
		params: InstanceRef,
		query: CacheRead,
		response: Schema.Array(ContentItem),
	}),
	CountLinkedModpackContent: endpoint('GET', '/instances/{id}/modpack/content/counts', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Record(ProjectType, Schema.optionalKey(Schema.Number)),
	}),
	AddProjectFromVersion: endpoint('POST', '/instances/{id}/projects', {
		auth: 'session',
		params: InstanceRef,
		body: NewProject,
		response: Schema.String,
		untimed: true,
	}),
	InstallProjectWithDependencies: endpoint('POST', '/instances/{id}/projects/with-dependencies', {
		auth: 'session',
		params: InstanceRef,
		body: InstallProjectWithDependenciesRequest,
		response: ResolveContentPlan,
		untimed: true,
	}),
	UpdateProject: endpoint('POST', '/instances/{id}/projects/update', {
		auth: 'session',
		params: InstanceRef,
		body: ProjectPath,
		response: Schema.String,
		untimed: true,
	}),
	SwitchProjectVersion: endpoint('POST', '/instances/{id}/projects/switch-version', {
		auth: 'session',
		params: InstanceRef,
		body: ProjectVersionSwitch,
		response: Schema.String,
		untimed: true,
	}),
	ToggleProject: endpoint('POST', '/instances/{id}/projects/toggle', {
		auth: 'session',
		params: InstanceRef,
		body: ProjectToggle,
		response: Schema.String,
	}),
	SetProjectLocked: endpoint('PUT', '/instances/{id}/projects/locked', {
		auth: 'session',
		params: InstanceRef,
		body: ProjectLock,
	}),
	RemoveProject: endpoint('POST', '/instances/{id}/projects/remove', {
		auth: 'session',
		params: InstanceRef,
		body: ProjectPath,
	}),
	InstallModpack: endpoint('POST', '/instances/{id}/modpack', {
		auth: 'session',
		params: InstanceRef,
		body: ModpackProject,
		response: InstallJobSnapshot,
		untimed: true,
	}),
	UpdateModpackVersion: endpoint('POST', '/instances/{id}/modpack/update', {
		auth: 'session',
		params: InstanceRef,
		body: ModpackVersion,
		response: InstallJobSnapshot,
		untimed: true,
	}),
	UnlinkModpack: endpoint('POST', '/instances/{id}/modpack/unlink', {
		auth: 'session',
		params: InstanceRef,
	}),
	RepairModpack: endpoint('POST', '/instances/{id}/modpack/repair', {
		auth: 'session',
		params: InstanceRef,
		response: InstallJobSnapshot,
		untimed: true,
	}),
	ListPackExportCandidates: endpoint('GET', '/instances/{id}/export-candidates', {
		auth: 'session',
		params: InstanceRef,
		query: ExportCandidatesQuery,
		response: Schema.Array(PackExportCandidate),
	}),
	SetSide: endpoint('POST', '/instances/{id}/content/side', {
		auth: 'session',
		params: InstanceRef,
		body: SideChange,
	}),
	SetSidesUnlocked: endpoint('POST', '/instances/{id}/content/sides-unlocked', {
		auth: 'session',
		params: InstanceRef,
		body: SidesUnlocked,
	}),
	RepairContent: endpoint('POST', '/instances/{id}/content/repair', {
		auth: 'session',
		params: InstanceRef,
		untimed: true,
	}),
}

export const instanceSharing = {
	GetSharedInstanceUsers: endpoint('GET', '/instances/{id}/shared/users', {
		auth: 'session',
		params: InstanceRef,
		response: SharedInstanceUsers,
	}),
	InviteSharedInstanceUsers: endpoint('POST', '/instances/{id}/shared/users', {
		auth: 'session',
		params: InstanceRef,
		body: UserIds,
		response: SharedInstanceUsers,
	}),
	RemoveSharedInstanceUsers: endpoint('POST', '/instances/{id}/shared/users/remove', {
		auth: 'session',
		params: InstanceRef,
		body: SharedUsersRemoval,
		response: SharedInstanceUsers,
	}),
	ListSharedInstanceInvites: endpoint('GET', '/instances/{id}/shared/invites', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.Array(SharedInstanceInvite),
	}),
	CreateSharedInstanceInviteLink: endpoint('POST', '/instances/{id}/shared/invites', {
		auth: 'session',
		params: InstanceRef,
		body: NewSharedInviteLink,
		response: SharedInstanceInviteLink,
	}),
	RevokeSharedInstanceInvite: endpoint('DELETE', '/instances/{id}/shared/invites/{invite_id}', {
		auth: 'session',
		params: SharedInstanceInviteRef,
	}),
	GetSharedInstancePublishPreview: endpoint('GET', '/instances/{id}/shared/publish-preview', {
		auth: 'session',
		params: InstanceRef,
		response: Schema.NullOr(SharedInstancePublishPreview),
	}),
	GetSharedInstancePublishSupportDetails: endpoint(
		'GET',
		'/instances/{id}/shared/publish-support-details',
		{ auth: 'session', params: InstanceRef, response: Schema.NullOr(Schema.String) },
	),
	EnsureSharedInstance: endpoint('PUT', '/instances/{id}/shared', {
		auth: 'session',
		params: InstanceRef,
		response: SharedInstanceAttachment,
	}),
	UnpublishSharedInstance: endpoint('DELETE', '/instances/{id}/shared', {
		auth: 'session',
		params: InstanceRef,
	}),
	UnlinkSharedInstance: endpoint('POST', '/instances/{id}/shared/unlink', {
		auth: 'session',
		params: InstanceRef,
	}),
	GetSharedInstanceRelinkPreview: endpoint('GET', '/instances/{id}/shared/relink-preview', {
		auth: 'session',
		params: InstanceRef,
		query: SharedInstanceRelinkQuery,
		response: SharedInstanceRelinkPreview,
	}),
	RelinkSharedInstance: endpoint('POST', '/instances/{id}/shared/relink', {
		auth: 'session',
		params: InstanceRef,
		body: SharedInstanceRelink,
	}),
	DismissSharedInstanceRestoredNotice: endpoint(
		'DELETE',
		'/instances/{id}/shared/restored-notice',
		{ auth: 'session', params: InstanceRef },
	),
	UnpublishRemoteSharedInstance: endpoint('DELETE', '/shared-instances/{id}', {
		auth: 'session',
		params: SharedInstanceRef,
	}),
	LeaveRemoteSharedInstance: endpoint('POST', '/shared-instances/{id}/leave', {
		auth: 'session',
		params: SharedInstanceRef,
	}),
}
