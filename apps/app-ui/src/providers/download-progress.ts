import { Effect, Stream } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

import { useAppEvent } from '../composables/use-app-event.ts'

export interface AppDownloadProgress {
	readonly progress: number
	readonly version: string | undefined
}

export const appDownloadProgressAtom = Atom.make<AppDownloadProgress>({
	progress: 0,
	version: undefined,
}).pipe(Atom.keepAlive)

/** `injectAppUpdateDownloadProgress()`. */
export const AppDownloadProgressKey = UiAtom.share(appDownloadProgressAtom, {
	name: 'AppUpdateDownloadProgress',
})

/**
 * Follows the launcher update's download, of `version` or of any version when it is empty, while
 * it runs: the old `subscribeToDownloadProgress`, whose unlisten is interrupting this.
 */
export const followDownloadProgress = (version: string) =>
	Effect.gen(function* () {
		const registry = yield* AtomRegistry.AtomRegistry
		yield* useAppEvent('loading').pipe(
			Stream.runForEach((event) =>
				Effect.sync(() => {
					if (event.event.type !== 'launcher_update') return
					if (version && event.event.version !== version) return
					registry.set(appDownloadProgressAtom, {
						progress: event.fraction ?? 1,
						version: event.event.version,
					})
				}),
			),
		)
	})
