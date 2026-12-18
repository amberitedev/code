/** What a Core answers over the connection: the engine's RPCs and its own. */
import { CoreAccessRpcs } from './core/access'
import { CoreBackupRpcs } from './core/backups'
import { CoreMachineRpcs } from './core/machine'
import { CoreServerRpcs } from './core/servers'
import { EngineRpcs } from './engine/index'
import { CoreSettingsRpcs } from './settings'

export const CoreRpcs = EngineRpcs.merge(
	CoreSettingsRpcs,
	CoreAccessRpcs,
	CoreMachineRpcs,
	CoreServerRpcs,
	CoreBackupRpcs,
)
