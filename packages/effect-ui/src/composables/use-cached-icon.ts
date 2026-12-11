import { Effect, Layer, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Query } from 'effect/ui'

import { IconCache } from '../providers/icon-cache.ts'

/**
 * A remote icon as a local URL from the App's icon cache (`useCachedIcon`). One entry per source
 * for the App's life, as the cache's in-memory map kept it, so a second Avatar of an icon shows it
 * at once. A failure shows the remote URL, as the old fallback did.
 */
export class CachedIcon extends Query.Service<CachedIcon>()('ui/CachedIcon', {
	args: { source: Schema.String },
	success: Schema.String,
	staleTime: 'Infinity',
	idleTimeToLive: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			IconCache,
			(cache) =>
				({ source }) =>
					cache.cacheIcon(source).pipe(
						Effect.tapError((error) => Effect.logWarning('Could not cache icon', error)),
						Effect.orElseSucceed(() => source),
					),
		),
	)
	/** No icon cache: every source shows as it is. */
	static readonly passthrough = Layer.provide(
		this.layer,
		Layer.succeed(IconCache, {
			cacheIcon: (source) =>
				typeof source === 'string'
					? Effect.succeed(source)
					: Effect.sync(() => URL.createObjectURL(source)),
			peekIcon: () => undefined,
		}),
	)
}

/** The args for `CachedIcon`: only `https://` sources are cached. */
export const cachedIconArgs = (source: string | null | undefined) =>
	source?.startsWith('https://') ? { source } : undefined

/** What `useCachedIcon` returned, from the source and its `CachedIcon` entry. */
export const cachedIconState = (
	source: string | null | undefined,
	result: AsyncResult.AsyncResult<string, unknown>,
) => {
	if (!cachedIconArgs(source)) return { src: source ?? undefined, pending: false }
	const url = Option.getOrUndefined(AsyncResult.value(result))
	return { src: url, pending: url === undefined }
}
