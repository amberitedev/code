import { Context, type Effect, Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

export const ServerSettingsBrowseModpacksArgs = Schema.Struct({
	serverId: Schema.String,
	from: Schema.Literal('reset-server'),
})
export type ServerSettingsBrowseModpacksArgs = typeof ServerSettingsBrowseModpacksArgs.Type

export interface ServerSettingsState {
	readonly siteUrl: string
	readonly isApp: boolean
	readonly saveBannerShown: boolean
}

export const initialServerSettingsState: ServerSettingsState = {
	siteUrl: '',
	isApp: false,
	saveBannerShown: false,
}

export const serverSettingsStateAtom = Atom.make<ServerSettingsState>(
	initialServerSettingsState,
).pipe(Atom.keepAlive)

/** Shared server-settings snapshot (`provideServerSettings` / `injectServerSettings`). */
export const ServerSettingsStateKey = UiAtom.share(serverSettingsStateAtom, {
	name: 'ServerSettingsState',
})

export interface ServerSettingsContext {
	readonly browseModpacks: (args: ServerSettingsBrowseModpacksArgs) => Effect.Effect<void>
	readonly closeModal?: Effect.Effect<void>
}

export class ServerSettings extends Context.Service<ServerSettings, ServerSettingsContext>()(
	'ui/ServerSettings',
) {}

export class BrowseServerModpacks extends Command.Service<BrowseServerModpacks>()(
	'ui/server-settings/BrowseModpacks',
	{ args: ServerSettingsBrowseModpacksArgs },
) {}

export class CloseServerSettingsModal extends Command.Service<CloseServerSettingsModal>()(
	'ui/server-settings/CloseModal',
	{},
) {}
