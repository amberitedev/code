import {
	gameOptions,
	type GameSettingsEditorState,
	type UpdateGameSettingsRequest,
} from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
import { Query } from 'effect/ui'

export type {
	EditableGameSetting,
	GameOptionCanonicalValue,
	GameOptionsSourceCandidate,
	GameOptionValidationError,
	GameSettingCategory,
	GameSettingLocaleLabel,
	GameSettingsEditorState,
	SaveGameSettingsResult,
	UpdateGameSettingsRequest,
} from '@amberite/contracts/app'

export const get_game_setting_locale_labels = (
	instanceId: string | undefined,
	locale: string,
	optionIds: ReadonlyArray<string>,
	refreshSources = false,
) =>
	Local.use((local) =>
		local.call(gameOptions.getGameSettingLabels, {
			body: {
				...(instanceId !== undefined && { instance_id: instanceId }),
				locale,
				option_ids: [...optionIds],
				refresh_sources: refreshSources,
			},
		}),
	)

export const list_game_options_sync_sources = () =>
	Local.use((local) => local.call(gameOptions.listGameOptionsSources))

export const get_synced_game_options_config = () =>
	Local.use((local) => local.call(gameOptions.getSyncedGameOptions))

/** The synced game settings editor's state: `gameSettingsQueryOptions()`. */
export class GetSyncedGameSettings extends Query.Service<GetSyncedGameSettings>()(
	'game-settings/GetSyncedGameSettings',
	{ success: wire<GameSettingsEditorState>(), error: ApiCallError, staleTime: '30 seconds' },
) {
	static readonly layer = this.toLayer(() => get_synced_game_options_config())
}

/** An instance's game settings editor state: `gameSettingsQueryOptions(instanceId)`. */
export class GetLocalGameSettings extends Query.Service<GetLocalGameSettings>()(
	'game-settings/GetLocalGameSettings',
	{
		args: { instanceId: Schema.String },
		success: wire<GameSettingsEditorState>(),
		error: ApiCallError,
		staleTime: '30 seconds',
	},
) {
	static readonly layer = this.toLayer(({ instanceId }) =>
		get_local_game_options_config(instanceId),
	)
}

export const save_synced_game_option_changes = (request: UpdateGameSettingsRequest) =>
	Local.use((local) => local.call(gameOptions.saveSyncedGameOptions, { body: request }))

export const get_local_game_options_config = (instanceId: string) =>
	Local.use((local) =>
		local.call(gameOptions.getInstanceGameOptions, { params: { id: instanceId } }),
	)

export const save_local_game_option_changes = (
	instanceId: string,
	request: UpdateGameSettingsRequest,
) =>
	Local.use((local) =>
		local.call(gameOptions.saveInstanceGameOptions, {
			params: { id: instanceId },
			body: request,
		}),
	)
