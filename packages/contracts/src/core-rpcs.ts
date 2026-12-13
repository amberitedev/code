/** What a Core answers over the connection: the engine's RPCs and its own. */
import { EngineRpcs } from './engine'
import { CoreSettingsRpcs } from './settings'

export const CoreRpcs = EngineRpcs.merge(CoreSettingsRpcs)
