import { library, localFiles } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Deferred, Effect } from 'effect'

import { localFileUrl } from '../local.ts'

/** Writes icon bytes to the App's icon cache and succeeds with the cached file's path. */
export const cacheIconBytes = (iconBytes: number[]) =>
	Local.use((local) =>
		local.call(library.cacheIcon, { body: new Blob([new Uint8Array(iconBytes)]) }),
	)

interface Pending<K> {
	get(key: K): Deferred.Deferred<string, ApiCallError> | undefined
	set(key: K, value: Deferred.Deferred<string, ApiCallError>): unknown
	delete(key: K): unknown
}

/**
 * `work` for `key`, shared by every caller while it runs. It runs detached, so a caller that is
 * interrupted leaves it running for the others. With `keep`, a success stays for later callers.
 */
const join = <K, R>(
	pending: Pending<K>,
	key: K,
	work: Effect.Effect<string, ApiCallError, R>,
	keep: boolean,
) =>
	Effect.suspend(() => {
		const known = pending.get(key)
		if (known) return Deferred.await(known)
		const deferred = Deferred.makeUnsafe<string, ApiCallError>()
		pending.set(key, deferred)
		return work.pipe(
			Effect.exit,
			Effect.flatMap((exit) => {
				if (!keep || exit._tag === 'Failure') pending.delete(key)
				return Deferred.done(deferred, exit)
			}),
			Effect.forkDetach,
			Effect.andThen(Deferred.await(deferred)),
		)
	})

/**
 * Icons as the App's local file URLs: a remote icon is downloaded once into the App's icon cache,
 * and a picked image is written there.
 */
export function createIconCache() {
	const pending = new Map<string, Deferred.Deferred<string, ApiCallError>>()
	const blobs = new WeakMap<Blob, Deferred.Deferred<string, ApiCallError>>()
	const resolvedUrls = new Map<string, string>()
	const resolvedBlobs = new WeakMap<Blob, string>()
	return {
		cacheIcon: (source: string | Blob): Effect.Effect<string, ApiCallError, Local> => {
			if (typeof source !== 'string') {
				const bytes = Effect.tryPromise({
					try: () => source.arrayBuffer(),
					catch: () => ApiCallError.of(0, 'unknown', 'Could not read the icon'),
				})
				return join(
					blobs,
					source,
					bytes.pipe(
						Effect.flatMap((buffer) => cacheIconBytes(Array.from(new Uint8Array(buffer)))),
						Effect.map(localFileUrl),
						Effect.tap((url) => Effect.sync(() => resolvedBlobs.set(source, url))),
					),
					true,
				)
			}
			if (!source.startsWith('https://')) return Effect.succeed(source)
			return join(
				pending,
				source,
				Local.use((local) => local.call(localFiles.cacheRemoteIcon, { body: { source } })).pipe(
					Effect.map(localFileUrl),
					Effect.tap((url) => Effect.sync(() => resolvedUrls.set(source, url))),
				),
				false,
			)
		},
		peekIcon: (source: string | Blob) =>
			typeof source === 'string' ? resolvedUrls.get(source) : resolvedBlobs.get(source),
	}
}
