import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export interface IconCacheContext {
	readonly cacheIcon: (source: string | Blob) => Effect.Effect<string, ApiCallError>
	readonly peekIcon: (source: string | Blob) => string | undefined
}

/** Caches remote or blob icons as local URLs (`provideIconCache` / `injectIconCache`). */
export class IconCache extends Context.Service<IconCache, IconCacheContext>()('ui/IconCache') {}
