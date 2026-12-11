import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export interface ModrinthClientShape {
	/** A request to Modrinth's API (labrinth) at `path`, such as `/v3/report`. */
	readonly labrinth: <A>(
		path: string,
		init?: { readonly method?: string; readonly body?: unknown },
	) => Effect.Effect<A, ApiCallError>
}

/**
 * Capability for direct Modrinth (labrinth) API requests, in place of `injectModrinthClient`.
 * Host-specific data (Local, Backend, Cores) is declared as domain `Query.Service` /
 * `Command.Service` capabilities in the feature that needs it.
 */
export class ModrinthClient extends Context.Service<ModrinthClient, ModrinthClientShape>()(
	'ui/ModrinthClient',
) {}
