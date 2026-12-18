import { Engine } from '@amberite/client-runtime/engine'
import { IconConfig } from '@amberite/contracts/engine'
import { renderIcon } from '@amberite/effect-ui/components/base/icon-editor-modal/render-icon'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { ActionFailed } from './commands.ts'

const RECENTS_KEY = 'icon-editor/recents'
const KEPT = 16

const recentsStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, Schema.Array(IconConfig)),
)

const recentsIn = (store: Effect.Success<typeof recentsStore>) =>
	store.get(RECENTS_KEY).pipe(
		Effect.map(Option.getOrElse((): ReadonlyArray<IconConfig> => [])),
		Effect.orElseSucceed((): ReadonlyArray<IconConfig> => []),
	)

const sameIcon = (a: IconConfig, b: IconConfig) =>
	a.symbol === b.symbol && JSON.stringify(a.background) === JSON.stringify(b.background)

/** The icons last saved in the icon editor, newest first. */
export class RecentIcons extends Query.Service<RecentIcons>()('playing/RecentIcons', {
	success: Schema.Array(IconConfig),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(Effect.map(recentsStore, (store) => () => recentsIn(store)))
}

/** Draws an icon made in the icon editor, makes it the instance's icon and keeps it in the recents. */
export class SaveEditedIcon extends Command.Service<SaveEditedIcon>()('playing/SaveEditedIcon', {
	args: { instanceId: Schema.String, config: IconConfig, symbolAsset: Schema.String },
	error: ActionFailed,
	invalidates: () => [RecentIcons.entry({})],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const store = yield* recentsStore
			return ({ instanceId, config, symbolAsset }) =>
				Effect.gen(function* () {
					const image = yield* Effect.tryPromise({
						try: async () =>
							new Uint8Array(await (await renderIcon(config, symbolAsset)).arrayBuffer()),
						catch: () => new ActionFailed({ reason: 'Could not draw the icon.' }),
					})
					yield* engine
						.SetEditedInstanceIcon({ instanceId, config, image })
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
					const recents = yield* recentsIn(store)
					yield* store
						.set(
							RECENTS_KEY,
							[config, ...recents.filter((recent) => !sameIcon(recent, config))].slice(0, KEPT),
						)
						.pipe(
							Effect.tapError((cause) => Effect.logError('Could not keep the recent icon', cause)),
							Effect.ignore,
						)
				})
		}),
	)
}
