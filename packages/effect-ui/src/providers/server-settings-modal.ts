import { Context, type Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import type { ServerSettingsTabId } from '../layouts/shared/server-settings/tabs.ts'

export const ServerSettingsTabIdSchema = Schema.Literals([
	'general',
	'installation',
	'sharing',
	'backups',
	'properties',
	'advanced',
])

export const BrowseServerContentArgs = Schema.Struct({
	serverId: Schema.String,
	type: Schema.Literals(['mod', 'plugin', 'datapack']),
})
export type BrowseServerContentArgs = typeof BrowseServerContentArgs.Type

export interface ServerSettingsModalContext {
	readonly openServerSettings: (options?: {
		readonly tabId?: ServerSettingsTabId
	}) => Effect.Effect<void>
	readonly browseServerContent?: (args: BrowseServerContentArgs) => Effect.Effect<void>
}

export class ServerSettingsModal extends Context.Service<
	ServerSettingsModal,
	ServerSettingsModalContext
>()('ui/ServerSettingsModal') {}

/** Opens the server settings modal, optionally focusing a tab (`openServerSettings`). */
export class OpenServerSettings extends Command.Service<OpenServerSettings>()(
	'ui/server-settings-modal/OpenServerSettings',
	{ args: { tabId: Schema.optional(ServerSettingsTabIdSchema) } },
) {}

/** Navigates to browse content for a server (`browseServerContent`). */
export class BrowseServerContent extends Command.Service<BrowseServerContent>()(
	'ui/server-settings-modal/BrowseServerContent',
	{ args: BrowseServerContentArgs },
) {}
