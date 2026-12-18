import * as Schema from 'effect/Schema'
import { Raw, endpoint } from './endpoint'
import { IconConfig } from '@modrinth/content-management'
import { Dialer } from './protocol'
import { CoreSession } from './core'
import {
	DesyncServerMode,
	ImportLauncherType,
	InstanceSyncedOptions,
	ProcessMetadata,
	ProjectType,
	World,
	WorldWithInstance,
} from './engine'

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

export const NewShortcut = Schema.Struct({
	instance_name: Schema.String,
	instance_id: Schema.String,
	output_path: Schema.String,
	server: Schema.NullOr(Schema.String),
	singleplayer_world: Schema.NullOr(Schema.String),
})
export type NewShortcut = typeof NewShortcut.Type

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

export const ModrinthCredentials = Schema.Struct({
	session: Schema.String,
	expires: Schema.String,
	user_id: Schema.String,
	active: Schema.Boolean,
})
export type ModrinthCredentials = typeof ModrinthCredentials.Type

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

export const health = {
	checkHealth: endpoint('GET', '/health', { auth: 'none' }),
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

export const desktop = {
	createShortcut: endpoint('POST', '/app/shortcuts', {
		auth: 'none',
		body: NewShortcut,
		response: Schema.String,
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

export const ops = {
	listOps: endpoint('GET', '/app/ops', { auth: 'none', response: Schema.Array(Schema.String) }),
	cancelOp: endpoint('DELETE', '/app/ops/{id}', { auth: 'none', params: IdParams }),
	uploadLocalFile: endpoint('POST', '/app/ops/upload', { auth: 'none', body: LocalUpload }),
	saveInstanceFileAs: endpoint('POST', '/app/ops/instance-file-save', {
		auth: 'none',
		body: InstanceFileSave,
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
