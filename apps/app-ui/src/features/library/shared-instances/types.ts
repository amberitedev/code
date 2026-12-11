import type { SharedIconConfig } from '@amberite/contracts/backend'

import type { InstanceLoader } from '../../../helpers/types.ts'

export type UninstalledSharedInstance = {
	readonly type: 'uninstalled_shared_instance'
	readonly id: string
	readonly shared_instance_id: string
	readonly role: 'owner' | 'member'
	readonly manager_id: string | null
	readonly name: string
	readonly icon_path?: string
	readonly icon_config?: SharedIconConfig | null
	readonly game_version: string
	readonly loader: InstanceLoader
}
