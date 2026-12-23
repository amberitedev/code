import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { defaultScreenshotsView, ScreenshotsView } from './screenshots.ts'

/** Every instance's Screenshots tab shares one layout, and the page of all of them has its own. */
const Page = Schema.Literals(['instance', 'global'])

const ScreenshotsViewTag = Query.Tag('playing/ScreenshotsView')

const viewStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, ScreenshotsView),
)

const keyOf = (page: typeof Page.Type) => `screenshots/view/${page}`

/** How the screenshots were last laid out, else the default. */
export class KeptScreenshotsView extends Query.Service<KeptScreenshotsView>()(
	'playing/KeptScreenshotsView',
	{
		args: { page: Page },
		success: ScreenshotsView,
		tags: [ScreenshotsViewTag],
		staleTime: 'Infinity',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			viewStore,
			(store) =>
				({ page }) =>
					Effect.option(store.get(keyOf(page))).pipe(
						Effect.map((kept) =>
							Option.getOrElse(Option.flatten(kept), () => defaultScreenshotsView),
						),
					),
		),
	)
}

/** Keeps how the screenshots are laid out for the next visit. */
export class SaveScreenshotsView extends Command.Service<SaveScreenshotsView>()(
	'playing/SaveScreenshotsView',
	{
		args: { page: Page, view: ScreenshotsView },
		mode: 'switch',
		invalidates: () => [ScreenshotsViewTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			viewStore,
			(store) =>
				({ page, view }) =>
					store.set(keyOf(page), view).pipe(
						Effect.tapError((cause) =>
							Effect.logError('Could not keep the screenshots layout', cause),
						),
						Effect.ignore,
					),
		),
	)
}
