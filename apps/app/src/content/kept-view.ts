import { Where } from '@amberite/client-runtime/instances'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { ContentView, defaultContentView, LayoutView, VisitView } from './content-view.ts'

const At = { where: Where, instanceId: Schema.String }

const ContentViewTag = Query.Tag('content/view')

const keyOf = ({ where, instanceId }: { readonly where: Where; readonly instanceId: string }) =>
	`content/view/${where._tag === 'Core' ? `${where.coreId}/` : ''}${instanceId}`

/** The tab, sorts and filters last as long as the App's window; the grouping outlives it. */
const stores = Effect.all({
	visit: Effect.map(KeyValueStore.KeyValueStore, (store) =>
		KeyValueStore.toSchemaStore(store, VisitView),
	).pipe(Effect.provide(KeyValueStore.layerStorage(() => globalThis.sessionStorage))),
	layout: Effect.map(KeyValueStore.KeyValueStore, (store) =>
		KeyValueStore.toSchemaStore(store, LayoutView),
	),
})

/** How an instance's content was last laid out, else the default. */
export class KeptContentView extends Query.Service<KeptContentView>()('content/KeptContentView', {
	args: At,
	success: ContentView,
	tags: [ContentViewTag],
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			stores,
			({ visit, layout }) =>
				(at) =>
					Effect.gen(function* () {
						const kept = yield* Effect.option(visit.get(keyOf(at)))
						const laidOut = yield* Effect.option(layout.get(keyOf(at)))
						return {
							...defaultContentView,
							...Option.getOrUndefined(Option.flatten(kept)),
							...Option.getOrUndefined(Option.flatten(laidOut)),
						}
					}),
		),
	)
}

/** Keeps how an instance's content is laid out for the next visit. */
export class SaveContentView extends Command.Service<SaveContentView>()('content/SaveContentView', {
	args: { ...At, view: ContentView },
	mode: 'switch',
	invalidates: () => [ContentViewTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			stores,
			({ visit, layout }) =>
				({ view: { type, sorts, filters, groupBy, collapsed }, ...at }) =>
					Effect.all(
						[
							visit.set(keyOf(at), { type, sorts, filters }),
							layout.set(keyOf(at), { groupBy, collapsed }),
						],
						{ discard: true },
					).pipe(
						Effect.tapError((cause) => Effect.logError('Could not keep the content layout', cause)),
						Effect.ignore,
					),
		),
	)
}
