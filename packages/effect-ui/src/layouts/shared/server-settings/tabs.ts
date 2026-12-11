import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import ListIcon from '@modrinth/assets/icons/list.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import TextQuoteIcon from '@modrinth/assets/icons/text-quote.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'

import type { Icon } from '../../../icons/Icon.ts'

export type ServerSettingsTabId =
	| 'general'
	| 'installation'
	| 'sharing'
	| 'backups'
	| 'properties'
	| 'advanced'

export interface ServerSettingsTabContext {
	/** `Archon.Servers.v0.Status`. */
	serverStatus?: 'installing' | 'broken' | 'available' | 'suspended' | null
	isShared: boolean
}

export interface ServerSettingsTabDefinition {
	id: ServerSettingsTabId
	label: string
	icon: Icon
	shown?: (ctx: ServerSettingsTabContext) => boolean
}

export const serverSettingsTabDefinitions: ServerSettingsTabDefinition[] = [
	{
		id: 'general',
		label: 'General',
		icon: SettingsIcon,
	},
	{
		id: 'installation',
		label: 'Installation',
		icon: WrenchIcon,
	},
	{
		id: 'sharing',
		label: 'Sharing',
		icon: UsersIcon,
		shown: ({ isShared }) => isShared,
	},
	{
		id: 'backups',
		label: 'Backups',
		icon: DatabaseBackupIcon,
	},
	{
		id: 'properties',
		label: 'Properties',
		icon: ListIcon,
		shown: ({ serverStatus }) => serverStatus !== 'installing',
	},
	{
		id: 'advanced',
		label: 'Advanced',
		icon: TextQuoteIcon,
	},
]
