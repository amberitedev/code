import * as Schema from 'effect/Schema'
import { Raw, Socket, Stream, endpoint } from './endpoint'
import { ApiError, ModLoader } from './protocol'
import { IconConfig } from '@modrinth/content-management'
import { Dialer, UserFriend, UserStatus } from './protocol'
import { CoreSession } from './core'
import {
	CachedSharedInstanceSummary,
	DesyncServerMode,
	EngineEvent,
	Hooks,
	ImportLauncherType,
	InstallJobSnapshot,
	InstanceLink,
	InstanceSyncedOptions,
	JavaVersion,
	MemorySettings,
	ProcessMetadata,
	ProjectType,
	SandboxSettings,
	WindowSize,
	World,
	WorldWithInstance,
} from './engine'

export const Platform = Schema.Literals(['windows', 'macos', 'linux'])
export type Platform = typeof Platform.Type

export const Boot = Schema.Struct({
	version: Schema.String,
	platform: Platform,
	os_version: Schema.String,
	/** A debug build. */
	dev: Schema.Boolean,
	updates_enabled: Schema.Boolean,
	/** Hover styles crash older macOS WebKit. */
	disable_mouseover: Schema.Boolean,
	/** The dev backend a debug build's dev config names. */
	backend_url: Schema.NullOr(Schema.String),
})
export type Boot = typeof Boot.Type

export const CoreTarget = Schema.Struct({
	core_id: Schema.String,
	account: Schema.String,
	/** The SHA-256 of the Core's certificate. */
	fingerprint: Schema.String,
	/** Where the Core is on its own network, `https://ip:port`. */
	address: Schema.String,
	/** Where the backend's introduction says the Core is. */
	introduced: Schema.NullOr(Schema.Array(Schema.String)),
})
export type CoreTarget = typeof CoreTarget.Type

export const Reached = Schema.Literals(['local', 'internet'])
export type Reached = typeof Reached.Type

export const CoreRoute = Schema.Struct({
	/** Requests to the Core go here. They are answered `core_offline` while it is not reached. */
	base: Schema.String,
	reached: Schema.NullOr(Reached),
	/**
	 * This device, for the backend to introduce to the Core. Set when the Core was not reached
	 * and no introduction was given.
	 */
	dialer: Schema.NullOr(Dialer),
})
export type CoreRoute = typeof CoreRoute.Type

export const NewCoreSession = Schema.Struct({
	core_id: Schema.String,
	account: Schema.String,
	fingerprint: Schema.String,
	ticket: Schema.String,
})
export type NewCoreSession = typeof NewCoreSession.Type

export const CoreSessionKey = Schema.Struct({
	core_id: Schema.String,
	account: Schema.String,
})
export type CoreSessionKey = typeof CoreSessionKey.Type

export const LocalFileQuery = Schema.Struct({
	path: Schema.String,
})
export type LocalFileQuery = typeof LocalFileQuery.Type

export const ThumbnailQuery = Schema.Struct({
	path: Schema.String,
	size: Schema.Number,
})
export type ThumbnailQuery = typeof ThumbnailQuery.Type

export const RemoteIcon = Schema.Struct({
	source: Schema.String,
})
export type RemoteIcon = typeof RemoteIcon.Type

export const FileStat = Schema.Struct({
	name: Schema.String,
	size: Schema.Number,
})
export type FileStat = typeof FileStat.Type

export const DialogFilter = Schema.Struct({
	name: Schema.String,
	/** Without the dot. */
	extensions: Schema.Array(Schema.String),
})
export type DialogFilter = typeof DialogFilter.Type

export const OpenDialog = Schema.Struct({
	title: Schema.NullOr(Schema.String),
	/** A folder to start in, or a file name, with or without its folder. */
	default_path: Schema.NullOr(Schema.String),
	directory: Schema.Boolean,
	multiple: Schema.Boolean,
	filters: Schema.Array(DialogFilter),
})
export type OpenDialog = typeof OpenDialog.Type

export const SaveDialog = Schema.Struct({
	title: Schema.NullOr(Schema.String),
	default_path: Schema.NullOr(Schema.String),
	filters: Schema.Array(DialogFilter),
})
export type SaveDialog = typeof SaveDialog.Type

export const ExternalLink = Schema.Struct({
	url: Schema.String,
})
export type ExternalLink = typeof ExternalLink.Type

export const LocalPath = Schema.Struct({
	path: Schema.String,
})
export type LocalPath = typeof LocalPath.Type

export const AppFolder = Schema.Union([
	Schema.Struct({
		folder: Schema.Literal('launcher_logs'),
	}),
	Schema.Struct({
		folder: Schema.Literal('app_db_backups'),
	}),
	Schema.Struct({
		folder: Schema.Literal('synced_options'),
	}),
	Schema.Struct({
		folder: Schema.Literal('screenshot'),
		instance_id: Schema.String,
		file_name: Schema.String,
	}),
])
export type AppFolder = typeof AppFolder.Type

export const NewShortcut = Schema.Struct({
	instance_name: Schema.String,
	instance_id: Schema.String,
	output_path: Schema.String,
	server: Schema.NullOr(Schema.String),
	singleplayer_world: Schema.NullOr(Schema.String),
})
export type NewShortcut = typeof NewShortcut.Type

export const WebviewLogLevel = Schema.Literals(['trace', 'debug', 'info', 'warn', 'error'])
export type WebviewLogLevel = typeof WebviewLogLevel.Type

export const WebviewLog = Schema.Struct({
	level: WebviewLogLevel,
	message: Schema.String,
})
export type WebviewLog = typeof WebviewLog.Type

export const FriendStatusPayload = Schema.Struct({
	user_id: Schema.String,
	profile_name: Schema.NullOr(Schema.String),
	last_update: Schema.String,
})
export type FriendStatusPayload = typeof FriendStatusPayload.Type

export const FriendPayload = Schema.Union([
	Schema.Struct({
		event: Schema.Literal('friend_request'),
		from: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('user_offline'),
		id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('status_update'),
		user_status: FriendStatusPayload,
	}),
	Schema.Struct({
		event: Schema.Literal('status_sync'),
	}),
	Schema.Struct({
		event: Schema.Literal('friend_request_rejected'),
		from: Schema.String,
	}),
])
export type FriendPayload = typeof FriendPayload.Type

export const OnboardingChecklist = Schema.Struct({
	has_created_instance: Schema.Boolean,
	has_logged_into_minecraft: Schema.Boolean,
	has_logged_into_modrinth: Schema.Boolean,
	show_checklist: Schema.Boolean,
})
export type OnboardingChecklist = typeof OnboardingChecklist.Type

export const InstanceGroupsChangedPayload = Schema.Struct({
	instance_ids: Schema.Array(Schema.String),
})
export type InstanceGroupsChangedPayload = typeof InstanceGroupsChangedPayload.Type

export const CommandPayload = Schema.Union([
	Schema.Struct({
		event: Schema.Literal('InstallMod'),
		id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('InstallVersion'),
		id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('InstallModpack'),
		id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('InstallServer'),
		id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('LaunchInstance'),
		id: Schema.String,
		server: Schema.NullOr(Schema.String),
		singleplayer_world: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		event: Schema.Literal('InstallSharedInstanceInvite'),
		invite_id: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('RunMRPack'),
		path: Schema.String,
	}),
	Schema.Struct({
		event: Schema.Literal('PlayHostingServer'),
		server_id: Schema.String,
		world_id: Schema.String,
	}),
])
export type CommandPayload = typeof CommandPayload.Type

export const AmberiteCommand = Schema.Struct({
	event: Schema.Literal('ApproveCore'),
	code: Schema.String,
})
export type AmberiteCommand = typeof AmberiteCommand.Type

export const Command = Schema.Union([CommandPayload, AmberiteCommand])
export type Command = typeof Command.Type

export const OpResponse = Schema.Struct({
	status: Schema.Number,
	body: Schema.String,
})
export type OpResponse = typeof OpResponse.Type

export const AppEvent = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('friend'),
		payload: FriendPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('notification'),
		payload: Schema.Unknown,
	}),
	Schema.Struct({
		type: Schema.Literal('onboarding_checklist'),
		payload: OnboardingChecklist,
	}),
	Schema.Struct({
		type: Schema.Literal('instance_groups_changed'),
		payload: InstanceGroupsChangedPayload,
	}),
	Schema.Struct({
		type: Schema.Literal('command'),
		payload: Command,
	}),
	Schema.Struct({
		type: Schema.Literal('game_option_locales_updated'),
	}),
	Schema.Struct({
		type: Schema.Literal('progress'),
		payload: Schema.Struct({
			op: Schema.String,
			stage: Schema.NullOr(Schema.String),
			done: Schema.Number,
			total: Schema.NullOr(Schema.Number),
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('op_ended'),
		payload: Schema.Struct({
			op: Schema.String,
			error: Schema.NullOr(ApiError),
			response: Schema.NullOr(OpResponse),
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('resync'),
	}),
	Schema.Struct({
		type: Schema.Literal('engine_started'),
		payload: Schema.Struct({
			error: Schema.NullOr(ApiError),
		}),
	}),
])
export type AppEvent = typeof AppEvent.Type

export const LocalEvent = Schema.Union([EngineEvent, AppEvent])
export type LocalEvent = typeof LocalEvent.Type

export const RecentIconConfigs = Schema.Array(IconConfig)
export type RecentIconConfigs = typeof RecentIconConfigs.Type

export const IdParams = Schema.Struct({
	id: Schema.String,
})
export type IdParams = typeof IdParams.Type

export const GameSettingCategory = Schema.Struct({
	id: Schema.String,
	is_custom: Schema.Boolean,
})
export type GameSettingCategory = typeof GameSettingCategory.Type

export const GameOptionKind = Schema.Literals(['vanilla', 'external'])
export type GameOptionKind = typeof GameOptionKind.Type

export const GameOptionCanonicalValue = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('bool'),
		value: Schema.Boolean,
	}),
	Schema.Struct({
		type: Schema.Literal('integer'),
		value: Schema.Number,
	}),
	Schema.Struct({
		type: Schema.Literal('decimal'),
		value: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('enum'),
		value: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('text'),
		value: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('string_list'),
		value: Schema.Array(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('key_binding'),
		value: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('external_raw'),
		value: Schema.String,
	}),
])
export type GameOptionCanonicalValue = typeof GameOptionCanonicalValue.Type

export const GameOptionValueState = Schema.Literals([
	'canonical',
	'uniform_local',
	'mixed',
	'unset',
	'invalid',
])
export type GameOptionValueState = typeof GameOptionValueState.Type

export const GameOptionEditorChoice = Schema.Struct({
	value: Schema.String,
})
export type GameOptionEditorChoice = typeof GameOptionEditorChoice.Type

export const GameOptionEditor = Schema.Struct({
	type: Schema.Literals([
		'bool',
		'integer',
		'decimal',
		'enum',
		'text',
		'string_list',
		'key_binding',
		'external_raw',
	]),
	min: Schema.NullOr(Schema.Number),
	max: Schema.NullOr(Schema.Number),
	step: Schema.NullOr(Schema.Number),
	unit: Schema.NullOr(Schema.String),
	choices: Schema.Array(GameOptionEditorChoice),
})
export type GameOptionEditor = typeof GameOptionEditor.Type

export const GameOptionCompatibilityStatus = Schema.Literals([
	'ready',
	'deferred',
	'waiting_for_file',
	'waiting_for_base',
	'not_available',
	'unsupported_value',
	'unmappable',
	'catalog_uncovered',
	'controlled',
	'degraded',
])
export type GameOptionCompatibilityStatus = typeof GameOptionCompatibilityStatus.Type

export const GameOptionMappingKind = Schema.Literals([
	'direct',
	'legacy',
	'migrated',
	'lossless',
	'lossy',
])
export type GameOptionMappingKind = typeof GameOptionMappingKind.Type

export const GameOptionCompatibilityReason = Schema.Literals([
	'launcher_controlled',
	'catalog_uncovered',
	'inspection_failed',
	'waiting_for_options_file',
	'unsupported_value',
	'migrates_on_write',
	'waiting_for_compatible_base',
	'missing_setting',
])
export type GameOptionCompatibilityReason = typeof GameOptionCompatibilityReason.Type

export const GameOptionCompatibilityBucket = Schema.Struct({
	instance_count: Schema.Number,
	write_keys: Schema.Array(Schema.String),
	eventual_keys: Schema.Array(Schema.String),
	game_versions: Schema.Array(Schema.String),
	status: GameOptionCompatibilityStatus,
	mapping: Schema.NullOr(GameOptionMappingKind),
	reason: Schema.NullOr(GameOptionCompatibilityReason),
})
export type GameOptionCompatibilityBucket = typeof GameOptionCompatibilityBucket.Type

export const GameOptionCompatibilitySummary = Schema.Struct({
	total_participating: Schema.Number,
	will_receive: Schema.Number,
	write_now: Schema.Number,
	left_local: Schema.Number,
	buckets: Schema.Array(GameOptionCompatibilityBucket),
})
export type GameOptionCompatibilitySummary = typeof GameOptionCompatibilitySummary.Type

export const GameOptionValidationError = Schema.Literals([
	'missing_value',
	'no_compatible_instances',
	'invalid_value',
	'changed_since_opened',
])
export type GameOptionValidationError = typeof GameOptionValidationError.Type

export const EditableGameSetting = Schema.Struct({
	option_id: Schema.String,
	category_id: Schema.String,
	kind: GameOptionKind,
	raw_key: Schema.NullOr(Schema.String),
	sync_enabled: Schema.Boolean,
	canonical_value: Schema.NullOr(GameOptionCanonicalValue),
	value_state: GameOptionValueState,
	option_revision: Schema.Number,
	editor: GameOptionEditor,
	compatibility: GameOptionCompatibilitySummary,
	validation_error: Schema.NullOr(GameOptionValidationError),
	controlled: Schema.Boolean,
})
export type EditableGameSetting = typeof EditableGameSetting.Type

export const GameSettingsEditorState = Schema.Struct({
	summary_revision: Schema.String,
	canonical_revision: Schema.Number,
	catalog_revision: Schema.Number,
	total_participating: Schema.Number,
	categories: Schema.Array(GameSettingCategory),
	settings: Schema.Array(EditableGameSetting),
})
export type GameSettingsEditorState = typeof GameSettingsEditorState.Type

export const GameSettingChange = Schema.Struct({
	option_id: Schema.String,
	base_option_revision: Schema.Number,
	sync_enabled: Schema.optionalKey(Schema.Boolean),
	canonical_value: Schema.optionalKey(Schema.NullOr(GameOptionCanonicalValue)),
})
export type GameSettingChange = typeof GameSettingChange.Type

export const UpdateGameSettingsRequest = Schema.Struct({
	expected_summary_revision: Schema.String,
	expected_canonical_revision: Schema.Number,
	expected_catalog_revision: Schema.Number,
	changes: Schema.Array(GameSettingChange),
})
export type UpdateGameSettingsRequest = typeof UpdateGameSettingsRequest.Type

export const SaveGameSettingsResult = Schema.Struct({
	state: Schema.NullOr(GameSettingsEditorState),
	applied: Schema.Number,
	migrated: Schema.Number,
	deferred: Schema.Number,
	unsupported: Schema.Number,
	failed: Schema.Number,
	conflicts: Schema.Array(Schema.String),
})
export type SaveGameSettingsResult = typeof SaveGameSettingsResult.Type

export const GameOptionsSourceDisabledReason = Schema.Literals([
	'installing_or_updating',
	'unsupported_version',
	'missing_options_file',
	'no_syncable_settings',
	'unreadable_options_file',
])
export type GameOptionsSourceDisabledReason = typeof GameOptionsSourceDisabledReason.Type

export const GameOptionsSourceCandidate = Schema.Struct({
	source_id: Schema.String,
	instance_id: Schema.String,
	name: Schema.String,
	icon_path: Schema.NullOr(Schema.String),
	game_version: Schema.NullOr(Schema.String),
	eligible: Schema.Boolean,
	disabled_reason: Schema.NullOr(GameOptionsSourceDisabledReason),
	recognized_setting_count: Schema.Number,
	custom_setting_count: Schema.Number,
})
export type GameOptionsSourceCandidate = typeof GameOptionsSourceCandidate.Type

export const GameSettingLabelsRequest = Schema.Struct({
	instance_id: Schema.optionalKey(Schema.String),
	locale: Schema.String,
	option_ids: Schema.Array(Schema.String),
	refresh_sources: Schema.Boolean,
})
export type GameSettingLabelsRequest = typeof GameSettingLabelsRequest.Type

export const GameSettingSourceProject = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
})
export type GameSettingSourceProject = typeof GameSettingSourceProject.Type

export const GameSettingSource = Schema.Struct({
	instance_id: Schema.String,
	file_name: Schema.String,
	file_path: Schema.String,
	project: Schema.NullOr(GameSettingSourceProject),
})
export type GameSettingSource = typeof GameSettingSource.Type

export const GameSettingLocaleLabel = Schema.Struct({
	label: Schema.String,
	choices: Schema.Record(Schema.String, Schema.String),
	source: Schema.NullOr(GameSettingSource),
})
export type GameSettingLocaleLabel = typeof GameSettingLocaleLabel.Type

export const GameSettingLocaleLabels = Schema.Struct({
	settings: Schema.Record(Schema.String, GameSettingLocaleLabel),
})
export type GameSettingLocaleLabels = typeof GameSettingLocaleLabels.Type

export const SyncedOption = Schema.Literals([
	'game_options',
	'command_history',
	'multiplayer_servers',
	'creative_hotbars',
	'screenshots',
	'resource_packs',
	'data_packs',
])
export type SyncedOption = typeof SyncedOption.Type

export const SyncedOptionJoinResolution = Schema.Literals(['use_synced', 'use_instance'])
export type SyncedOptionJoinResolution = typeof SyncedOptionJoinResolution.Type

export const InstanceSyncedOptionUpdate = Schema.Struct({
	option: SyncedOption,
	enabled: Schema.Boolean,
	resolution: Schema.optionalKey(SyncedOptionJoinResolution),
})
export type InstanceSyncedOptionUpdate = typeof InstanceSyncedOptionUpdate.Type

export const SyncedOptionQuery = Schema.Struct({
	option: SyncedOption,
})
export type SyncedOptionQuery = typeof SyncedOptionQuery.Type

export const SyncedOptionJoinAction = Schema.Literals([
	'seed_shared',
	'attach',
	'merge',
	'requires_resolution',
])
export type SyncedOptionJoinAction = typeof SyncedOptionJoinAction.Type

export const SyncedOptionJoinPreview = Schema.Struct({
	action: SyncedOptionJoinAction,
})
export type SyncedOptionJoinPreview = typeof SyncedOptionJoinPreview.Type

export const GlobalSyncedOptions = Schema.Struct({
	game_options: Schema.Boolean,
	command_history: Schema.Boolean,
	multiplayer_servers: Schema.Boolean,
	creative_hotbars: Schema.Boolean,
	screenshots: Schema.Boolean,
	resource_packs: Schema.Boolean,
	data_packs: Schema.Boolean,
})
export type GlobalSyncedOptions = typeof GlobalSyncedOptions.Type

export const SyncedOptionCapability = Schema.Struct({
	option: SyncedOption,
	supported: Schema.Boolean,
	disabled_reason: Schema.NullOr(Schema.String),
})
export type SyncedOptionCapability = typeof SyncedOptionCapability.Type

export const SyncedOptionsOverview = Schema.Struct({
	global_options: GlobalSyncedOptions,
	capabilities: Schema.Array(SyncedOptionCapability),
})
export type SyncedOptionsOverview = typeof SyncedOptionsOverview.Type

export const GlobalSyncedOptionUpdate = Schema.Struct({
	option: SyncedOption,
	enabled: Schema.Boolean,
	base_instance_id: Schema.optionalKey(Schema.String),
})
export type GlobalSyncedOptionUpdate = typeof GlobalSyncedOptionUpdate.Type

export const SyncedOptionsRebuild = Schema.Struct({
	instance_id: Schema.optionalKey(Schema.String),
})
export type SyncedOptionsRebuild = typeof SyncedOptionsRebuild.Type

export const CommandHistory = Schema.Struct({
	contents: Schema.String,
})
export type CommandHistory = typeof CommandHistory.Type

export const SyncedServer = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	address: Schema.String,
	accept_textures: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
})
export type SyncedServer = typeof SyncedServer.Type

export const SyncedPackType = Schema.Literals(['resourcepack', 'datapack'])
export type SyncedPackType = typeof SyncedPackType.Type

export const SyncedPackQuery = Schema.Struct({
	project_type: SyncedPackType,
})
export type SyncedPackQuery = typeof SyncedPackQuery.Type

export const SyncedPacks = Schema.Array(Schema.Unknown)
export type SyncedPacks = typeof SyncedPacks.Type

export const NewSyncedPack = Schema.Struct({
	path: Schema.String,
	project_type: SyncedPackType,
	game_versions: Schema.Array(Schema.String),
})
export type NewSyncedPack = typeof NewSyncedPack.Type

export const SyncedPackUpdate = Schema.Struct({
	enabled: Schema.Boolean,
})
export type SyncedPackUpdate = typeof SyncedPackUpdate.Type

export const InstancePack = Schema.Struct({
	project_path: Schema.String,
})
export type InstancePack = typeof InstancePack.Type

export const InstancePackParams = Schema.Struct({
	id: Schema.String,
	pack_id: Schema.String,
})
export type InstancePackParams = typeof InstancePackParams.Type

export const PackSyncTarget = Schema.Struct({
	instance_id: Schema.String,
	name: Schema.String,
	game_version: Schema.String,
	compatible: Schema.Boolean,
	participating: Schema.Boolean,
})
export type PackSyncTarget = typeof PackSyncTarget.Type

export const PackSyncPreview = Schema.Struct({
	pack: Schema.Unknown,
	instances: Schema.Array(PackSyncTarget),
})
export type PackSyncPreview = typeof PackSyncPreview.Type

export const DesyncQuery = Schema.Struct({
	mode: DesyncServerMode,
})
export type DesyncQuery = typeof DesyncQuery.Type

export const ScreenshotFile = Schema.Struct({
	id: Schema.String,
	instance_id: Schema.String,
	instance_name: Schema.String,
	file_name: Schema.String,
	created_at: Schema.String,
	modified_at: Schema.Number,
	group_id: Schema.NullOr(Schema.String),
	path: Schema.String,
})
export type ScreenshotFile = typeof ScreenshotFile.Type

export const ScreenshotKey = Schema.Struct({
	instance_id: Schema.String,
	file_name: Schema.String,
})
export type ScreenshotKey = typeof ScreenshotKey.Type

export const ScreenshotEditSaveMode = Schema.Literals(['create_copy', 'replace_edit'])
export type ScreenshotEditSaveMode = typeof ScreenshotEditSaveMode.Type

export const ScreenshotEdit = Schema.Struct({
	instance_id: Schema.String,
	file_name: Schema.String,
	mode: ScreenshotEditSaveMode,
})
export type ScreenshotEdit = typeof ScreenshotEdit.Type

export const ScreenshotExport = Schema.Struct({
	keys: Schema.Array(ScreenshotKey),
	export_path: Schema.String,
})
export type ScreenshotExport = typeof ScreenshotExport.Type

export const ScreenshotMove = Schema.Struct({
	keys: Schema.Array(ScreenshotKey),
	target_instance_id: Schema.String,
})
export type ScreenshotMove = typeof ScreenshotMove.Type

export const ScreenshotGroup = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
})
export type ScreenshotGroup = typeof ScreenshotGroup.Type

export const NewScreenshotGroup = Schema.Struct({
	name: Schema.String,
	screenshot_ids: Schema.Array(Schema.String),
})
export type NewScreenshotGroup = typeof NewScreenshotGroup.Type

export const ScreenshotGroupUpdate = Schema.Struct({
	name: Schema.String,
})
export type ScreenshotGroupUpdate = typeof ScreenshotGroupUpdate.Type

export const ScreenshotGroupMembershipUpdate = Schema.Struct({
	screenshot_id: Schema.String,
	group_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type ScreenshotGroupMembershipUpdate = typeof ScreenshotGroupMembershipUpdate.Type

export const ScreenshotGroupImport = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	screenshot_ids: Schema.Array(Schema.String),
})
export type ScreenshotGroupImport = typeof ScreenshotGroupImport.Type

export const Cape = Schema.Struct({
	/** An identifier for this cape, potentially unique to the owning player. */
	id: Schema.String,
	/** The name of the cape. */
	name: Schema.String,
	/** The URL of the cape PNG texture. */
	texture: Schema.String,
	/**
	 * Whether the cape is currently equipped in the Minecraft profile of its corresponding
	 * player.
	 */
	is_equipped: Schema.Boolean,
})
export type Cape = typeof Cape.Type

export const SkinModel = Schema.Literals(['CLASSIC', 'SLIM', 'UNKNOWN'])
export type SkinModel = typeof SkinModel.Type

export const SkinSource = Schema.Literals(['default', 'custom_external', 'custom'])
export type SkinSource = typeof SkinSource.Type

export const Skin = Schema.Struct({
	/** A key used to recognize this skin texture. */
	texture_key: Schema.String,
	/** The name of the skin, if available. */
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** The section this skin should be grouped under, if available. */
	section: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** The variant of the skin model. */
	variant: SkinModel,
	/**
	 * The UUID of the cape that this skin uses, if any.
	 *
	 * If `None`, this skin uses no cape.
	 */
	cape_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** The URL of the skin PNG texture. Can also be a data URL. */
	texture: Schema.String,
	/** The source of the skin, which represents how the app knows about it. */
	source: SkinSource,
	/**
	 * Whether the skin is currently equipped in the Minecraft profile of its corresponding
	 * player.
	 */
	is_equipped: Schema.Boolean,
})
export type Skin = typeof Skin.Type

export const NewCustomSkin = Schema.Struct({
	texture_blob: Schema.Array(Schema.Number),
	variant: SkinModel,
	cape: Schema.optionalKey(Schema.NullOr(Cape)),
})
export type NewCustomSkin = typeof NewCustomSkin.Type

export const CustomSkinSave = Schema.Struct({
	skin: Skin,
	texture_blob: Schema.Array(Schema.Number),
	variant: SkinModel,
	cape: Schema.optionalKey(Schema.NullOr(Cape)),
	replace_texture: Schema.Boolean,
})
export type CustomSkinSave = typeof CustomSkinSave.Type

export const SkinFlushQuery = Schema.Struct({
	profile_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type SkinFlushQuery = typeof SkinFlushQuery.Type

export const UrlOrBlob = Schema.Union([Schema.String, Schema.Array(Schema.Number)])
export type UrlOrBlob = typeof UrlOrBlob.Type

export const SkinPreviewRender = Schema.Struct({
	skin: Skin,
	cape_texture: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type SkinPreviewRender = typeof SkinPreviewRender.Type

export const SkinEarsQuery = Schema.Struct({
	texture: UrlOrBlob,
	slim: Schema.Boolean,
})
export type SkinEarsQuery = typeof SkinEarsQuery.Type

export const SkinEarsTexture = Schema.Struct({
	width: Schema.Number,
	height: Schema.Number,
	/** Base64. */
	rgba: Schema.String,
})
export type SkinEarsTexture = typeof SkinEarsTexture.Type

export const SkinEarsTexturePair = Schema.Struct({
	base: SkinEarsTexture,
	emissive: Schema.optionalKey(Schema.NullOr(SkinEarsTexture)),
})
export type SkinEarsTexturePair = typeof SkinEarsTexturePair.Type

export const SkinEars = Schema.Struct({
	skin: SkinEarsTexturePair,
	displaced_skin: Schema.optionalKey(Schema.NullOr(SkinEarsTexturePair)),
	wing: Schema.optionalKey(Schema.NullOr(SkinEarsTexturePair)),
	cape: Schema.optionalKey(Schema.NullOr(SkinEarsTexturePair)),
	quads: Schema.Array(
		Schema.Struct({
			part: Schema.Literals(['head', 'torso', 'left_arm', 'right_arm', 'left_leg', 'right_leg']),
			texture: Schema.Literals(['skin', 'displaced_skin', 'wing', 'cape']),
			positions: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number])),
			uvs: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
		}),
	),
})
export type SkinEars = typeof SkinEars.Type

export const DebugExport = Schema.Struct({
	op: Schema.String,
	path: Schema.String,
})
export type DebugExport = typeof DebugExport.Type

export const ExternalSave = Schema.Struct({
	op: Schema.String,
	path: Schema.String,
	url: Schema.String,
	headers: Schema.Record(Schema.String, Schema.String),
})
export type ExternalSave = typeof ExternalSave.Type

export const LocalUpload = Schema.Struct({
	op: Schema.String,
	url: Schema.String,
	headers: Schema.Record(Schema.String, Schema.String),
	path: Schema.String,
	/** The name a multipart upload sends, the name of `path` by default. */
	file_name: Schema.NullOr(Schema.String),
	/** Sends the file as this multipart form field rather than as the raw body. */
	multipart_field: Schema.NullOr(Schema.String),
})
export type LocalUpload = typeof LocalUpload.Type

export const InstanceFileSave = Schema.Struct({
	op: Schema.String,
	instance_id: Schema.String,
	/** The file's path in the instance. */
	path: Schema.String,
	destination: Schema.String,
})
export type InstanceFileSave = typeof InstanceFileSave.Type

export const AvailableUpdate = Schema.Struct({
	version: Schema.String,
})
export type AvailableUpdate = typeof AvailableUpdate.Type

export const UpdateDownload = Schema.Struct({
	op: Schema.String,
})
export type UpdateDownload = typeof UpdateDownload.Type

export const RestartAfterUpdate = Schema.Struct({
	restart: Schema.Boolean,
})
export type RestartAfterUpdate = typeof RestartAfterUpdate.Type

export const MinecraftCharacterExpressionState = Schema.Literals(['ACTIVE', 'INACTIVE', 'UNKNOWN'])
export type MinecraftCharacterExpressionState = typeof MinecraftCharacterExpressionState.Type

export const MinecraftSkin = Schema.Struct({
	/**
	 * The UUID of this skin object.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint this UUID
	 * changes every time the player changes their skin, even if the skin
	 * texture is the same as before.
	 */
	id: Schema.String,
	/**
	 * The selection state of the skin.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint this
	 * is always `ACTIVE`, as only a single skin representing the current
	 * skin is returned.
	 */
	state: MinecraftCharacterExpressionState,
	/**
	 * The URL to the skin texture.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint the file
	 * name for this URL is a hash of the skin texture, so that different
	 * players using the same skin texture will share a texture URL.
	 */
	url: Schema.String,
	/**
	 * A hash of the skin texture.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint this
	 * is always set and the same as the file name of the skin texture URL.
	 */
	textureKey: Schema.NullOr(Schema.String),
	/** The player model variant this skin is for. */
	variant: SkinModel,
	/**
	 * User-friendly name for the skin.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint this is
	 * only set if the player has not set a custom skin, and this skin object
	 * is therefore the default skin for the player's UUID.
	 */
	alias: Schema.NullOr(Schema.String),
})
export type MinecraftSkin = typeof MinecraftSkin.Type

export const MinecraftCape = Schema.Struct({
	/** The UUID of the cape. */
	id: Schema.String,
	/** The selection state of the cape. */
	state: MinecraftCharacterExpressionState,
	/** The URL to the cape texture. */
	url: Schema.String,
	/** The user-friendly name for the cape. */
	alias: Schema.String,
})
export type MinecraftCape = typeof MinecraftCape.Type

export const MinecraftProfile = Schema.Struct({
	/** The UUID of the player. */
	id: Schema.String,
	/** The username of the player. */
	name: Schema.String,
	/**
	 * The skins the player is known to have.
	 *
	 * As of 2025-04-08, in the production Mojang profile endpoint every
	 * player has a single skin.
	 */
	skins: Schema.Array(MinecraftSkin),
	/** The capes the player is known to have. */
	capes: Schema.Array(MinecraftCape),
})
export type MinecraftProfile = typeof MinecraftProfile.Type

export const MinecraftAccountSummary = Schema.Struct({
	profile: MinecraftProfile,
	expires: Schema.String,
	active: Schema.Boolean,
})
export type MinecraftAccountSummary = typeof MinecraftAccountSummary.Type

export const MinecraftAccountParams = Schema.Struct({
	id: Schema.String,
})
export type MinecraftAccountParams = typeof MinecraftAccountParams.Type

export const ModrinthCredentials = Schema.Struct({
	session: Schema.String,
	expires: Schema.String,
	user_id: Schema.String,
	active: Schema.Boolean,
})
export type ModrinthCredentials = typeof ModrinthCredentials.Type

export const ModrinthAuthFlow = Schema.Literals(['sign-in', 'sign-up'])
export type ModrinthAuthFlow = typeof ModrinthAuthFlow.Type

export const ModrinthSignIn = Schema.Struct({
	flow: ModrinthAuthFlow,
	add_account: Schema.Boolean,
})
export type ModrinthSignIn = typeof ModrinthSignIn.Type

export const ServerJoin = Schema.Struct({
	instance_id: Schema.String,
	address: Schema.String,
})
export type ServerJoin = typeof ServerJoin.Type

export const SingleplayerJoin = Schema.Struct({
	instance_id: Schema.String,
	/** The world's folder in `saves`. */
	world: Schema.String,
})
export type SingleplayerJoin = typeof SingleplayerJoin.Type

export const InstanceVisibility = Schema.Struct({
	instance_id: Schema.String,
	hidden: Schema.Boolean,
})
export type InstanceVisibility = typeof InstanceVisibility.Type

export const RecentWorldsQuery = Schema.Struct({
	limit: Schema.Number,
	/** A JSON array of statuses; every status when absent. */
	display_statuses: Schema.NullOr(Schema.String),
})
export type RecentWorldsQuery = typeof RecentWorldsQuery.Type

export const InstanceGroupDefinition = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
})
export type InstanceGroupDefinition = typeof InstanceGroupDefinition.Type

export const InstanceGroupMembershipUpdate = Schema.Struct({
	instance_id: Schema.String,
	group_ids: Schema.Array(Schema.String),
})
export type InstanceGroupMembershipUpdate = typeof InstanceGroupMembershipUpdate.Type

export const InstanceGroupRef = Schema.Struct({
	id: Schema.String,
})
export type InstanceGroupRef = typeof InstanceGroupRef.Type

export const NewInstanceGroup = Schema.Struct({
	name: Schema.String,
})
export type NewInstanceGroup = typeof NewInstanceGroup.Type

export const InstanceGroupUpdate = Schema.Struct({
	name: Schema.String,
})
export type InstanceGroupUpdate = typeof InstanceGroupUpdate.Type

export const AppTheme = Schema.Literals(['dark', 'light', 'oled', 'cocoa', 'retro', 'system'])
export type AppTheme = typeof AppTheme.Type

export const DefaultPage = Schema.Literals(['Home', 'Library'])
export type DefaultPage = typeof DefaultPage.Type

export const FeatureFlag = Schema.Literals([
	'page_path',
	'project_background',
	'server_ram_as_bytes_always_on',
	'always_show_app_controls',
	'show_sync_instances_update_modal',
	'pride_fundraiser',
	'servers_in_app',
	'server_project_qa',
	'i18n_debug',
	'localhost_sign_in',
	'show_version_environment_column',
	'connected_submenus',
	'sandbox_install_ctas',
])
export type FeatureFlag = typeof FeatureFlag.Type

export const Settings = Schema.Struct({
	max_concurrent_downloads: Schema.Number,
	max_concurrent_writes: Schema.Number,
	theme: AppTheme,
	locale: Schema.String,
	default_page: DefaultPage,
	collapsed_navigation: Schema.Boolean,
	hide_nametag_skins_page: Schema.Boolean,
	advanced_rendering: Schema.Boolean,
	native_decorations: Schema.Boolean,
	toggle_sidebar: Schema.Boolean,
	sync_theme_across_devices: Schema.Boolean,
	sync_behavior_across_devices: Schema.Boolean,
	sync_features_across_devices: Schema.Boolean,
	show_files_tab_in_instances: Schema.Boolean,
	show_worlds_tab_in_instances: Schema.Boolean,
	show_screenshots_tab_in_instances: Schema.Boolean,
	show_skin_selector_in_sidebar: Schema.Boolean,
	show_jump_in: Schema.Boolean,
	always_show_copy_details: Schema.Boolean,
	hide_installed_modpacks: Schema.Boolean,
	advanced_filters_collapsed: Schema.Boolean,
	dismissed_photosensitivity_filter_warning: Schema.Boolean,
	friends_active_collapsed: Schema.Boolean,
	friends_online_collapsed: Schema.Boolean,
	friends_offline_collapsed: Schema.Boolean,
	friends_pending_collapsed: Schema.Boolean,
	telemetry: Schema.Boolean,
	discord_rpc: Schema.Boolean,
	personalized_ads: Schema.Boolean,
	extra_launch_args: Schema.Array(Schema.String),
	custom_env_vars: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
	memory: MemorySettings,
	force_fullscreen: Schema.Boolean,
	game_resolution: WindowSize,
	hide_on_process_start: Schema.Boolean,
	refocus_on_game_close: Schema.Boolean,
	compact_instance_cards: Schema.Boolean,
	show_play_time: Schema.Boolean,
	warn_on_unknown_modpacks: Schema.Boolean,
	skip_non_essential_warnings: Schema.Boolean,
	hooks: Hooks,
	sandbox: SandboxSettings,
	custom_dir: Schema.NullOr(Schema.String),
	prev_custom_dir: Schema.NullOr(Schema.String),
	developer_mode: Schema.Boolean,
	feature_flags: Schema.Record(FeatureFlag, Schema.optionalKey(Schema.Boolean)),
	skipped_update: Schema.NullOr(Schema.String),
	pending_update_toast_for_version: Schema.NullOr(Schema.String),
	auto_download_updates: Schema.NullOr(Schema.Boolean),
	version: Schema.Number,
})
export type Settings = typeof Settings.Type

export const JavaTest = Schema.Struct({
	path: Schema.String,
	major_version: Schema.Number,
})
export type JavaTest = typeof JavaTest.Type

export const JavaAtPath = JavaVersion
export type JavaAtPath = typeof JavaAtPath.Type

export const Launcher = Schema.Struct({
	launcher_type: ImportLauncherType,
})
export type Launcher = typeof Launcher.Type

export const LauncherFolder = Schema.Struct({
	launcher_type: ImportLauncherType,
	base_path: Schema.String,
})
export type LauncherFolder = typeof LauncherFolder.Type

export const ImportableInstance = Schema.Struct({
	launcher_type: ImportLauncherType,
	instance_folder: Schema.String,
})
export type ImportableInstance = typeof ImportableInstance.Type

export const InstanceToImport = Schema.Struct({
	launcher_type: ImportLauncherType,
	base_path: Schema.String,
	/** The folder's name under `base_path`. */
	instance_folder: Schema.String,
})
export type InstanceToImport = typeof InstanceToImport.Type

export const ImportJob = InstallJobSnapshot
export type ImportJob = typeof ImportJob.Type

export const CreatePackLocation = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('fromVersionId'),
		project_id: Schema.String,
		version_id: Schema.String,
		title: Schema.String,
		icon_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	}),
	Schema.Struct({
		type: Schema.Literal('fromFile'),
		path: Schema.String,
	}),
])
export type CreatePackLocation = typeof CreatePackLocation.Type

export const InstallModpackPreview = Schema.Struct({
	name: Schema.String,
	gameVersion: Schema.String,
	modloader: ModLoader,
	loaderVersion: Schema.NullOr(Schema.String),
	icon: Schema.NullOr(Schema.String),
	iconUrl: Schema.NullOr(Schema.String),
	link: Schema.NullOr(InstanceLink),
	/** Modrinth does not know the file. */
	unknownFile: Schema.Boolean,
	externalFilesInModpack: Schema.Array(Schema.String),
})
export type InstallModpackPreview = typeof InstallModpackPreview.Type

export const InstallCreateInstanceRequest = Schema.Struct({
	name: Schema.String,
	gameVersion: Schema.String,
	loader: ModLoader,
	loaderVersion: Schema.NullOr(Schema.String),
	iconPath: Schema.NullOr(Schema.String),
	iconConfig: Schema.optionalKey(Schema.NullOr(IconConfig)),
	link: Schema.optionalKey(Schema.NullOr(InstanceLink)),
})
export type InstallCreateInstanceRequest = typeof InstallCreateInstanceRequest.Type

export const InstallPostInstallEdit = Schema.Struct({
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** Absent keeps the pack's icon; `null` removes it. */
	iconPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
	link: Schema.optionalKey(Schema.NullOr(InstanceLink)),
})
export type InstallPostInstallEdit = typeof InstallPostInstallEdit.Type

export const PackInstall = Schema.Struct({
	location: CreatePackLocation,
	postInstallEdit: Schema.optionalKey(Schema.NullOr(InstallPostInstallEdit)),
})
export type PackInstall = typeof PackInstall.Type

export const InstancePlay = Schema.Struct({
	instance_id: Schema.String,
	server_address: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type InstancePlay = typeof InstancePlay.Type

export const ContentPathQuery = Schema.Struct({
	project_path: Schema.String,
})
export type ContentPathQuery = typeof ContentPathQuery.Type

export const LocalProject = Schema.Struct({
	path: Schema.String,
	project_type: Schema.optionalKey(Schema.NullOr(ProjectType)),
})
export type LocalProject = typeof LocalProject.Type

export const LocalContentFile = Schema.Struct({
	path: Schema.String,
})
export type LocalContentFile = typeof LocalContentFile.Type

export const MrpackExport = Schema.Struct({
	location: Schema.String,
	included_overrides: Schema.Array(Schema.String),
	excluded_overrides: Schema.Array(Schema.String),
	version_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	description: Schema.optionalKey(Schema.NullOr(Schema.String)),
	name: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type MrpackExport = typeof MrpackExport.Type

export const LocalIcon = Schema.Struct({
	path: Schema.NullOr(Schema.String),
})
export type LocalIcon = typeof LocalIcon.Type

export const GeneratedIcon = Schema.Struct({
	config: IconConfig,
	/** The symbol, a PNG. */
	symbol_bytes: Schema.Array(Schema.Number),
	add_to_recents: Schema.Boolean,
})
export type GeneratedIcon = typeof GeneratedIcon.Type

export const GeneratedInstanceIcon = Schema.Struct({
	config: IconConfig,
	/** The symbol, a PNG. */
	symbol_bytes: Schema.Array(Schema.Number),
	only_if_empty: Schema.Boolean,
})
export type GeneratedInstanceIcon = typeof GeneratedInstanceIcon.Type

export const SharePublish = Schema.Struct({
	op: Schema.String,
	instance_id: Schema.String,
	/** The instance's files this version sends, by their path in the instance. */
	file_paths: Schema.Array(Schema.String),
	/** Files the latest version shares that this one drops. */
	removed_paths: Schema.Array(Schema.String),
	/**
	 * A Core the account owns that runs a server of this instance, which keeps the share's
	 * home copy.
	 */
	server_core_id: Schema.NullOr(Schema.String),
})
export type SharePublish = typeof SharePublish.Type

export const health = {
	checkHealth: endpoint('GET', '/health', { auth: 'none' }),
}

export const boot = {
	getBoot: endpoint('GET', '/app/boot', { auth: 'none', response: Boot }),
}

export const pairedCores = {
	connectCore: endpoint('POST', '/app/cores/connect', {
		auth: 'none',
		body: CoreTarget,
		response: CoreRoute,
	}),
	signInToCore: endpoint('POST', '/app/cores/sessions', {
		auth: 'none',
		body: NewCoreSession,
		response: CoreSession,
	}),
	signOutOfCore: endpoint('DELETE', '/app/cores/sessions', { auth: 'none', query: CoreSessionKey }),
	checkCoreSession: endpoint('GET', '/app/cores/sessions', {
		auth: 'none',
		query: CoreSessionKey,
		response: Schema.Boolean,
	}),
}

export const events = {
	eventSocket: endpoint('GET', '/events', {
		auth: 'none',
		response: Socket(LocalEvent, Schema.Null),
	}),
}

export const localFiles = {
	getLocalFile: endpoint('GET', '/app/file', {
		auth: 'none',
		query: LocalFileQuery,
		response: Stream,
	}),
	getThumbnail: endpoint('GET', '/app/thumbnail', {
		auth: 'none',
		query: ThumbnailQuery,
		response: Stream,
	}),
	cacheRemoteIcon: endpoint('POST', '/app/icons/remote', {
		auth: 'none',
		body: RemoteIcon,
		response: Schema.String,
	}),
	readLocalFile: endpoint('GET', '/app/fs/read', {
		auth: 'none',
		query: LocalFileQuery,
		response: Stream,
	}),
	statLocalFile: endpoint('GET', '/app/fs/stat', {
		auth: 'none',
		query: LocalFileQuery,
		response: FileStat,
	}),
}

export const desktop = {
	pickFiles: endpoint('POST', '/app/dialog/open', {
		auth: 'none',
		body: OpenDialog,
		response: Schema.NullOr(Schema.Array(Schema.String)),
	}),
	pickSavePath: endpoint('POST', '/app/dialog/save', {
		auth: 'none',
		body: SaveDialog,
		response: Schema.NullOr(Schema.String),
	}),
	openUrl: endpoint('POST', '/app/opener/url', { auth: 'none', body: ExternalLink }),
	openPath: endpoint('POST', '/app/opener/path', { auth: 'none', body: LocalPath }),
	revealPath: endpoint('POST', '/app/opener/reveal', { auth: 'none', body: LocalPath }),
	openFolder: endpoint('POST', '/app/folders/open', { auth: 'none', body: AppFolder }),
	createShortcut: endpoint('POST', '/app/shortcuts', {
		auth: 'none',
		body: NewShortcut,
		response: Schema.String,
	}),
	checkNetworkMetered: endpoint('GET', '/app/network/metered', {
		auth: 'none',
		response: Schema.Boolean,
	}),
	logFromWebview: endpoint('POST', '/app/webview-log', {
		auth: 'none',
		body: Schema.Array(WebviewLog),
	}),
	getOpeningCommand: endpoint('GET', '/app/opening-command', {
		auth: 'none',
		response: Schema.NullOr(Command),
	}),
	getJavaAt: endpoint('GET', '/app/java', { auth: 'none', query: LocalPath, response: JavaAtPath }),
	testJavaAt: endpoint('GET', '/app/java/test', {
		auth: 'none',
		query: JavaTest,
		response: Schema.Boolean,
	}),
}

export const library = {
	listRecentIconConfigs: endpoint('GET', '/app/library/recent-icon-configs', {
		auth: 'none',
		response: RecentIconConfigs,
	}),
	listHiddenInstances: endpoint('GET', '/app/library/hidden-instances', {
		auth: 'none',
		response: Schema.Array(Schema.String),
	}),
	setInstanceHidden: endpoint('PUT', '/app/library/hidden-instances', {
		auth: 'none',
		body: InstanceVisibility,
	}),
	cacheIcon: endpoint('POST', '/app/library/icons', {
		auth: 'none',
		body: Raw,
		response: Schema.String,
	}),
	cacheGeneratedIcon: endpoint('POST', '/app/library/icons/generated', {
		auth: 'none',
		body: GeneratedIcon,
		response: Schema.String,
	}),
	setGeneratedInstanceIcon: endpoint('PUT', '/app/instances/{id}/icon/generated', {
		auth: 'none',
		params: IdParams,
		body: GeneratedInstanceIcon,
		response: Schema.NullOr(Schema.String),
	}),
	listRecentWorlds: endpoint('GET', '/app/worlds/recent', {
		auth: 'none',
		query: RecentWorldsQuery,
		response: Schema.Array(WorldWithInstance),
	}),
	listInstanceWorlds: endpoint('GET', '/app/instances/{id}/worlds', {
		auth: 'none',
		params: IdParams,
		response: Schema.Array(World),
	}),
}

export const instanceGroups = {
	listInstanceGroups: endpoint('GET', '/app/instance-groups', {
		auth: 'none',
		response: Schema.Array(InstanceGroupDefinition),
	}),
	listInstanceGroupMemberships: endpoint('GET', '/app/instance-groups/memberships', {
		auth: 'none',
		response: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	}),
	createInstanceGroup: endpoint('POST', '/app/instance-groups', {
		auth: 'none',
		body: NewInstanceGroup,
		response: InstanceGroupDefinition,
	}),
	renameInstanceGroup: endpoint('PATCH', '/app/instance-groups/{id}', {
		auth: 'none',
		params: InstanceGroupRef,
		body: InstanceGroupUpdate,
		response: InstanceGroupDefinition,
	}),
	deleteInstanceGroup: endpoint('DELETE', '/app/instance-groups/{id}', {
		auth: 'none',
		params: InstanceGroupRef,
	}),
	setInstanceGroupOrder: endpoint('PUT', '/app/instance-groups/order', {
		auth: 'none',
		body: Schema.Array(Schema.String),
	}),
	setInstanceGroupMemberships: endpoint('PUT', '/app/instance-groups/memberships', {
		auth: 'none',
		body: Schema.Array(InstanceGroupMembershipUpdate),
	}),
}

export const gameOptions = {
	listGameOptionsSources: endpoint('GET', '/app/game-options/sources', {
		auth: 'none',
		response: Schema.Array(GameOptionsSourceCandidate),
	}),
	getSyncedGameOptions: endpoint('GET', '/app/game-options', {
		auth: 'none',
		response: GameSettingsEditorState,
	}),
	previewSyncedGameOptions: endpoint('POST', '/app/game-options/preview', {
		auth: 'none',
		body: UpdateGameSettingsRequest,
		response: GameSettingsEditorState,
	}),
	saveSyncedGameOptions: endpoint('PATCH', '/app/game-options', {
		auth: 'none',
		body: UpdateGameSettingsRequest,
		response: SaveGameSettingsResult,
	}),
	getInstanceGameOptions: endpoint('GET', '/app/instances/{id}/game-options', {
		auth: 'none',
		params: IdParams,
		response: GameSettingsEditorState,
	}),
	previewInstanceGameOptions: endpoint('POST', '/app/instances/{id}/game-options/preview', {
		auth: 'none',
		params: IdParams,
		body: UpdateGameSettingsRequest,
		response: GameSettingsEditorState,
	}),
	saveInstanceGameOptions: endpoint('PATCH', '/app/instances/{id}/game-options', {
		auth: 'none',
		params: IdParams,
		body: UpdateGameSettingsRequest,
		response: SaveGameSettingsResult,
	}),
	getGameSettingLabels: endpoint('POST', '/app/game-options/labels', {
		auth: 'none',
		body: GameSettingLabelsRequest,
		response: GameSettingLocaleLabels,
	}),
}

export const syncedOptions = {
	setInstanceSyncedOption: endpoint('PUT', '/app/instances/{id}/synced-options', {
		auth: 'none',
		params: IdParams,
		body: InstanceSyncedOptionUpdate,
	}),
	previewSyncedOptionJoin: endpoint('GET', '/app/instances/{id}/synced-options/join-preview', {
		auth: 'none',
		params: IdParams,
		query: SyncedOptionQuery,
		response: SyncedOptionJoinPreview,
	}),
	getInstanceSyncedOptions: endpoint('GET', '/app/instances/{id}/synced-options', {
		auth: 'none',
		params: IdParams,
		response: SyncedOptionsOverview,
	}),
	listInstancesSyncedOptions: endpoint('GET', '/app/synced-options/instances', {
		auth: 'none',
		response: Schema.Record(Schema.String, InstanceSyncedOptions),
	}),
	getGlobalSyncedOptions: endpoint('GET', '/app/synced-options', {
		auth: 'none',
		response: GlobalSyncedOptions,
	}),
	getInitializedSyncedOptions: endpoint('GET', '/app/synced-options/initialized', {
		auth: 'none',
		response: GlobalSyncedOptions,
	}),
	setGlobalSyncedOption: endpoint('PUT', '/app/synced-options', {
		auth: 'none',
		body: GlobalSyncedOptionUpdate,
		response: GlobalSyncedOptions,
	}),
	rebuildSyncedOptions: endpoint('POST', '/app/synced-options/rebuild', {
		auth: 'none',
		body: SyncedOptionsRebuild,
	}),
	getCommandHistory: endpoint('GET', '/app/synced-options/command-history', {
		auth: 'none',
		response: Schema.String,
	}),
	setCommandHistory: endpoint('PUT', '/app/synced-options/command-history', {
		auth: 'none',
		body: CommandHistory,
		response: Schema.String,
	}),
	listSyncedServers: endpoint('GET', '/app/synced-servers', {
		auth: 'none',
		response: Schema.Array(SyncedServer),
	}),
	updateSyncedServer: endpoint('PUT', '/app/synced-servers', { auth: 'none', body: SyncedServer }),
	removeSyncedServer: endpoint('DELETE', '/app/synced-servers/{id}', {
		auth: 'none',
		params: IdParams,
	}),
}

export const syncedPacks = {
	listSyncedPacks: endpoint('GET', '/app/synced-packs', {
		auth: 'none',
		query: SyncedPackQuery,
		response: SyncedPacks,
	}),
	uploadSyncedPack: endpoint('POST', '/app/synced-packs', { auth: 'none', body: NewSyncedPack }),
	setSyncedPackEnabled: endpoint('PATCH', '/app/synced-packs/{id}', {
		auth: 'none',
		params: IdParams,
		body: SyncedPackUpdate,
	}),
	removeSyncedPack: endpoint('DELETE', '/app/synced-packs/{id}', {
		auth: 'none',
		params: IdParams,
	}),
	previewPackSync: endpoint('GET', '/app/instances/{id}/synced-packs/preview', {
		auth: 'none',
		params: IdParams,
		query: InstancePack,
		response: PackSyncPreview,
	}),
	syncPack: endpoint('POST', '/app/instances/{id}/synced-packs', {
		auth: 'none',
		params: IdParams,
		body: InstancePack,
	}),
	desyncPack: endpoint('DELETE', '/app/instances/{id}/synced-packs/{pack_id}', {
		auth: 'none',
		params: InstancePackParams,
		query: DesyncQuery,
	}),
}

export const screenshots = {
	listInstanceScreenshots: endpoint('GET', '/app/instances/{id}/screenshots', {
		auth: 'none',
		params: IdParams,
		response: Schema.Array(ScreenshotFile),
	}),
	listScreenshots: endpoint('GET', '/app/screenshots', {
		auth: 'none',
		response: Schema.Array(ScreenshotFile),
	}),
	listSyncedScreenshots: endpoint('GET', '/app/screenshots/synced', {
		auth: 'none',
		response: Schema.Array(ScreenshotFile),
	}),
	saveEditedScreenshot: endpoint('POST', '/app/screenshots/edits', {
		auth: 'none',
		query: ScreenshotEdit,
		body: Raw,
		response: ScreenshotFile,
	}),
	deleteScreenshots: endpoint('DELETE', '/app/screenshots', {
		auth: 'none',
		body: Schema.Array(ScreenshotKey),
	}),
	exportScreenshots: endpoint('POST', '/app/screenshots/export', {
		auth: 'none',
		body: ScreenshotExport,
	}),
	moveScreenshots: endpoint('POST', '/app/screenshots/move', {
		auth: 'none',
		body: ScreenshotMove,
		response: Schema.Array(ScreenshotKey),
	}),
	listScreenshotGroups: endpoint('GET', '/app/screenshot-groups', {
		auth: 'none',
		response: Schema.Array(ScreenshotGroup),
	}),
	createScreenshotGroup: endpoint('POST', '/app/screenshot-groups', {
		auth: 'none',
		body: NewScreenshotGroup,
		response: ScreenshotGroup,
	}),
	renameScreenshotGroup: endpoint('PATCH', '/app/screenshot-groups/{id}', {
		auth: 'none',
		params: IdParams,
		body: ScreenshotGroupUpdate,
		response: ScreenshotGroup,
	}),
	deleteScreenshotGroup: endpoint('DELETE', '/app/screenshot-groups/{id}', {
		auth: 'none',
		params: IdParams,
	}),
	setScreenshotGroupMemberships: endpoint('PUT', '/app/screenshot-groups/memberships', {
		auth: 'none',
		body: Schema.Array(ScreenshotGroupMembershipUpdate),
	}),
	importScreenshotGroups: endpoint('POST', '/app/screenshot-groups/import', {
		auth: 'none',
		body: Schema.Array(ScreenshotGroupImport),
	}),
}

export const friends = {
	listFriends: endpoint('GET', '/app/friends', {
		auth: 'none',
		response: Schema.Array(UserFriend),
	}),
	listFriendStatuses: endpoint('GET', '/app/friend-statuses', {
		auth: 'none',
		response: Schema.Array(UserStatus),
	}),
	addFriend: endpoint('POST', '/app/friends/{id}', { auth: 'none', params: IdParams }),
	removeFriend: endpoint('DELETE', '/app/friends/{id}', { auth: 'none', params: IdParams }),
}

export const skins = {
	listCapes: endpoint('GET', '/app/skins/capes', { auth: 'none', response: Schema.Array(Cape) }),
	listSkins: endpoint('GET', '/app/skins', { auth: 'none', response: Schema.Array(Skin) }),
	saveCustomSkin: endpoint('POST', '/app/skins', {
		auth: 'none',
		body: CustomSkinSave,
		response: Skin,
	}),
	removeCustomSkin: endpoint('DELETE', '/app/skins', { auth: 'none', body: Skin }),
	setCustomSkinOrder: endpoint('PUT', '/app/skins/order', {
		auth: 'none',
		body: Schema.Array(Schema.String),
	}),
	addAndEquipCustomSkin: endpoint('POST', '/app/skins/equipped', {
		auth: 'none',
		body: NewCustomSkin,
		response: Skin,
	}),
	equipSkin: endpoint('PUT', '/app/skins/equipped', { auth: 'none', body: Skin }),
	unequipSkin: endpoint('DELETE', '/app/skins/equipped', { auth: 'none' }),
	flushPendingSkinChange: endpoint('POST', '/app/skins/flush', {
		auth: 'none',
		query: SkinFlushQuery,
	}),
	normalizeSkinTexture: endpoint('POST', '/app/skins/normalize', {
		auth: 'none',
		body: UrlOrBlob,
		response: Raw,
	}),
	renderSkinPreview: endpoint('POST', '/app/skins/render/preview', {
		auth: 'none',
		body: SkinPreviewRender,
		response: Schema.String,
	}),
	renderSkinHead: endpoint('POST', '/app/skins/render/head', {
		auth: 'none',
		body: Skin,
		response: Schema.String,
	}),
	getSkinEars: endpoint('POST', '/app/skins/ears', {
		auth: 'none',
		body: SkinEarsQuery,
		response: Schema.NullOr(SkinEars),
	}),
}

export const ops = {
	listOps: endpoint('GET', '/app/ops', { auth: 'none', response: Schema.Array(Schema.String) }),
	cancelOp: endpoint('DELETE', '/app/ops/{id}', { auth: 'none', params: IdParams }),
	exportDebugInfo: endpoint('POST', '/app/ops/debug-export', { auth: 'none', body: DebugExport }),
	saveExternalFile: endpoint('POST', '/app/ops/external-save', {
		auth: 'none',
		body: ExternalSave,
	}),
	uploadLocalFile: endpoint('POST', '/app/ops/upload', { auth: 'none', body: LocalUpload }),
	saveInstanceFileAs: endpoint('POST', '/app/ops/instance-file-save', {
		auth: 'none',
		body: InstanceFileSave,
	}),
}

export const updates = {
	checkForUpdate: endpoint('POST', '/app/updates/check', {
		auth: 'none',
		response: Schema.NullOr(AvailableUpdate),
	}),
	getUpdateSize: endpoint('GET', '/app/updates/size', {
		auth: 'none',
		response: Schema.NullOr(Schema.Number),
	}),
	downloadUpdate: endpoint('POST', '/app/ops/update-download', {
		auth: 'none',
		body: UpdateDownload,
	}),
	discardDownloadedUpdate: endpoint('DELETE', '/app/updates/downloaded', { auth: 'none' }),
	setRestartAfterUpdate: endpoint('PUT', '/app/updates/restart-after', {
		auth: 'none',
		body: RestartAfterUpdate,
	}),
	restartApp: endpoint('POST', '/app/restart', { auth: 'none' }),
}

export const localAccounts = {
	checkMinecraftReachable: endpoint('GET', '/app/accounts/minecraft/reachable', { auth: 'none' }),
	signInToMinecraft: endpoint('POST', '/app/accounts/minecraft/login', {
		auth: 'none',
		response: MinecraftAccountSummary,
	}),
	listMinecraftAccounts: endpoint('GET', '/app/accounts/minecraft', {
		auth: 'none',
		response: Schema.Array(MinecraftAccountSummary),
	}),
	getDefaultMinecraftAccount: endpoint('GET', '/app/accounts/minecraft/default', {
		auth: 'none',
		response: Schema.NullOr(Schema.String),
	}),
	setDefaultMinecraftAccount: endpoint('PUT', '/app/accounts/minecraft/default', {
		auth: 'none',
		body: Schema.String,
	}),
	removeMinecraftAccount: endpoint('DELETE', '/app/accounts/minecraft/{id}', {
		auth: 'none',
		params: MinecraftAccountParams,
	}),
	signInToModrinth: endpoint('POST', '/app/accounts/modrinth/login', {
		auth: 'none',
		body: ModrinthSignIn,
		response: ModrinthCredentials,
	}),
	cancelModrinthSignIn: endpoint('DELETE', '/app/accounts/modrinth/login', { auth: 'none' }),
	signOutOfModrinth: endpoint('POST', '/app/accounts/modrinth/logout', { auth: 'none' }),
	getActiveModrinthAccount: endpoint('GET', '/app/accounts/modrinth/active', {
		auth: 'none',
		response: Schema.NullOr(ModrinthCredentials),
	}),
	listModrinthAccounts: endpoint('GET', '/app/accounts/modrinth', {
		auth: 'none',
		response: Schema.Array(ModrinthCredentials),
	}),
	setActiveModrinthAccount: endpoint('PUT', '/app/accounts/modrinth/active', {
		auth: 'none',
		body: Schema.String,
	}),
	removeModrinthAccount: endpoint('DELETE', '/app/accounts/modrinth/{id}', {
		auth: 'none',
		params: IdParams,
	}),
}

export const launch = {
	playInstance: endpoint('POST', '/app/launch/instance', {
		auth: 'none',
		body: InstancePlay,
		response: ProcessMetadata,
	}),
	joinServer: endpoint('POST', '/app/launch/server', { auth: 'none', body: ServerJoin }),
	joinSingleplayerWorld: endpoint('POST', '/app/launch/singleplayer', {
		auth: 'none',
		body: SingleplayerJoin,
	}),
}

export const settings = {
	getSettings: endpoint('GET', '/app/settings', { auth: 'none', response: Settings }),
	setSettings: endpoint('PUT', '/app/settings', { auth: 'none', body: Settings }),
	cancelDirectoryChange: endpoint('DELETE', '/app/settings/directory-change', { auth: 'none' }),
	getDefaultAppDirectory: endpoint('GET', '/app/settings/default-directory', {
		auth: 'none',
		response: Schema.String,
	}),
	getSandboxUnavailableReason: endpoint('GET', '/app/settings/sandbox-unavailable-reason', {
		auth: 'none',
		response: Schema.NullOr(Schema.String),
	}),
}

export const onboarding = {
	getOnboardingChecklist: endpoint('GET', '/app/onboarding/checklist', {
		auth: 'none',
		response: OnboardingChecklist,
	}),
	skipCreateInstanceOnboarding: endpoint('POST', '/app/onboarding/checklist/skip-create-instance', {
		auth: 'none',
	}),
}

export const launcherImport = {
	listImportableInstances: endpoint('GET', '/app/import/instances', {
		auth: 'none',
		query: LauncherFolder,
		response: Schema.Array(Schema.String),
	}),
	checkImportableInstance: endpoint('GET', '/app/import/instance', {
		auth: 'none',
		query: ImportableInstance,
		response: Schema.Boolean,
	}),
	getDefaultLauncherPath: endpoint('GET', '/app/import/default-path', {
		auth: 'none',
		query: Launcher,
		response: Schema.NullOr(Schema.String),
	}),
	importInstance: endpoint('POST', '/app/import', {
		auth: 'none',
		body: InstanceToImport,
		response: ImportJob,
	}),
}

export const localInstalls = {
	previewModpack: endpoint('POST', '/app/install/modpack-preview', {
		auth: 'none',
		body: CreatePackLocation,
		response: InstallModpackPreview,
	}),
	createInstance: endpoint('POST', '/app/install/instances', {
		auth: 'none',
		body: InstallCreateInstanceRequest,
		response: InstallJobSnapshot,
	}),
	createModpackInstance: endpoint('POST', '/app/install/modpack-instances', {
		auth: 'none',
		body: PackInstall,
		response: InstallJobSnapshot,
	}),
	installPackToInstance: endpoint('POST', '/app/install/instances/{id}/pack', {
		auth: 'none',
		params: IdParams,
		body: PackInstall,
		response: InstallJobSnapshot,
	}),
}

export const instancePaths = {
	getInstancePath: endpoint('GET', '/app/instances/{id}/path', {
		auth: 'none',
		params: IdParams,
		response: Schema.String,
	}),
	getInstanceContentPath: endpoint('GET', '/app/instances/{id}/content-path', {
		auth: 'none',
		params: IdParams,
		query: ContentPathQuery,
		response: Schema.String,
	}),
	addProjectFromPath: endpoint('POST', '/app/instances/{id}/projects/from-path', {
		auth: 'none',
		params: IdParams,
		body: LocalProject,
		response: Schema.String,
	}),
	checkFileOnModrinth: endpoint('POST', '/app/content/on-modrinth', {
		auth: 'none',
		body: LocalContentFile,
		response: Schema.Boolean,
	}),
	exportMrpack: endpoint('POST', '/app/instances/{id}/export-mrpack', {
		auth: 'none',
		params: IdParams,
		body: MrpackExport,
	}),
	setInstanceIconFromPath: endpoint('PUT', '/app/instances/{id}/icon', {
		auth: 'none',
		params: IdParams,
		body: LocalIcon,
	}),
}

export const localSharing = {
	canUseSharedInstances: endpoint('GET', '/app/sharing/available', {
		auth: 'none',
		response: Schema.Boolean,
	}),
	getCachedSharedLibrary: endpoint('GET', '/app/sharing/library', {
		auth: 'none',
		response: Schema.Array(CachedSharedInstanceSummary),
	}),
	setCachedSharedLibrary: endpoint('PUT', '/app/sharing/library', {
		auth: 'none',
		body: Schema.Array(CachedSharedInstanceSummary),
	}),
	publishSharedInstance: endpoint('POST', '/app/ops/shared-instance-publish', {
		auth: 'none',
		body: SharePublish,
	}),
}
