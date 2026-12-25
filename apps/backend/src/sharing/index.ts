import type { Handlers } from '../served'
import { coreKeyHandlers } from './core'
import { memberHandlers, publicInviteHandlers } from './invites'
import { moderationHandlers } from './moderation'
import { playerHandlers } from './servers'
import { shareHandlers } from './shares'
import { versionHandlers } from './versions'

// Sharing metadata, as Modrinth's App expects it. The files themselves live on Cores; see pool.ts.

export { coresFollowing, forgetServer } from './servers'
export { dropStored, leavingShares } from './shares'
export { versionReady } from './versions'

/** The shared instance calls: public, signed-in, and a Core key's own (`coreKeyHandlers`). */
export const sharingHandlers = {
	...publicInviteHandlers,
	...shareHandlers,
	...memberHandlers,
	...versionHandlers,
	...moderationHandlers,
	...playerHandlers,
	...coreKeyHandlers,
} satisfies Handlers
