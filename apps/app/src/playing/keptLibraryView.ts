import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import { Command, Query } from 'effect/ui'
import * as Struct from 'effect/Struct'

import { defaultLibraryView, LibraryView } from './library.ts'

const KEY = 'library/view'
const LibraryViewTag = Query.Tag(KEY)

const VisitView = LibraryView.mapFields(Struct.pick(['tab', 'search']))
const LayoutView = LibraryView.mapFields(Struct.pick(['filters', 'displays']))

/** The tab and the search last as long as the App's window; the layout outlives it. */
const stores = Effect.all({
	visit: Effect.map(KeyValueStore.KeyValueStore, (store) =>
		KeyValueStore.toSchemaStore(store, VisitView),
	).pipe(Effect.provide(KeyValueStore.layerStorage(() => globalThis.sessionStorage))),
	layout: Effect.map(KeyValueStore.KeyValueStore, (store) =>
		KeyValueStore.toSchemaStore(store, LayoutView),
	),
})

/**
 * The library as it was last shown, else the default. A query, so a return to Home draws it from
 * the cache in its first frame.
 */
export class KeptLibraryView extends Query.Service<KeptLibraryView>()('playing/KeptLibraryView', {
	success: LibraryView,
	tags: [LibraryViewTag],
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			stores,
			({ visit, layout }) =>
				() =>
					Effect.gen(function* () {
						const visited = yield* Effect.option(visit.get(KEY))
						const laidOut = yield* Effect.option(layout.get(KEY))
						return {
							...defaultLibraryView,
							...Option.getOrUndefined(Option.flatten(visited)),
							...Option.getOrUndefined(Option.flatten(laidOut)),
						}
					}),
		),
	)
}

/** Keeps how the library shows for the next visit. */
export class SaveLibraryView extends Command.Service<SaveLibraryView>()('playing/SaveLibraryView', {
	args: { view: LibraryView },
	mode: 'switch',
	invalidates: () => [LibraryViewTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			stores,
			({ visit, layout }) =>
				({ view: { tab, search, filters, displays } }) =>
					Effect.all([visit.set(KEY, { tab, search }), layout.set(KEY, { filters, displays })], {
						discard: true,
					}).pipe(
						Effect.tapError((cause) => Effect.logError('Could not keep the library layout', cause)),
						Effect.ignore,
					),
		),
	)
}
