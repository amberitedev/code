import { Where } from '@amberite/client-runtime/instances'
import { IconConfig } from '@amberite/contracts/engine'
import { randomIcon } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { renderIcon } from '@amberite/ui/components/base/icon-editor-modal/render-icon'
import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { engines, onEngine } from '../content/engineCall.ts'
import { ActionFailed } from './commands.ts'

const local = Where.cases.Local.make({})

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

const drawIcon = (config: IconConfig, symbolAsset: string) =>
	Effect.tryPromise({
		try: async () => new Uint8Array(await (await renderIcon(config, symbolAsset)).arrayBuffer()),
		catch: () => new ActionFailed({ reason: 'Could not draw the icon.' }),
	})

/** Draws an icon made in the icon editor into a file the engine copies as a new instance's icon. */
export const drawIconFile = Effect.fn('icons.drawIconFile')(function* (
	fs: FileSystem.FileSystem,
	config: IconConfig,
	symbolAsset: string,
) {
	const image = yield* drawIcon(config, symbolAsset)
	return yield* fs.makeTempFile({ suffix: '.png' }).pipe(
		Effect.tap((path) => fs.writeFile(path, image)),
		Effect.mapError(({ message }) => new ActionFailed({ reason: message })),
	)
})

const saveIcon = Effect.fn('icons.saveIcon')(function* (
	where: Where,
	instanceId: string,
	config: IconConfig,
	symbolAsset: string,
) {
	const image = yield* drawIcon(config, symbolAsset)
	yield* onEngine(where, (engine) =>
		engine.SetEditedInstanceIcon({ instanceId, config, image }),
	).pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message })))
})

/** Gives the instance a random icon, other than the one it has. */
export class RandomizeInstanceIcon extends Command.Service<RandomizeInstanceIcon>()(
	'playing/RandomizeInstanceIcon',
	{
		args: { instanceId: Schema.String, current: Schema.NullOr(IconConfig) },
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(engines, (context) => ({ instanceId, current }) => {
			const icon = randomIcon(current)
			return icon === undefined
				? Effect.void
				: saveIcon(local, instanceId, icon.config, icon.symbolAsset).pipe(Effect.provide(context))
		}),
	)
}

/** Draws an icon made in the icon editor, makes it the instance's icon and keeps it in the recents. */
export class SaveEditedIcon extends Command.Service<SaveEditedIcon>()('playing/SaveEditedIcon', {
	args: {
		where: Schema.optional(Where),
		instanceId: Schema.String,
		config: IconConfig,
		symbolAsset: Schema.String,
	},
	error: ActionFailed,
	invalidates: () => [RecentIcons.entry({})],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const context = yield* engines
			const store = yield* recentsStore
			return ({ where = local, instanceId, config, symbolAsset }) =>
				Effect.gen(function* () {
					yield* saveIcon(where, instanceId, config, symbolAsset)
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
				}).pipe(Effect.provide(context))
		}),
	)
}
