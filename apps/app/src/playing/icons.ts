import { Engine } from '@amberite/client-runtime/engine'
import { Where } from '@amberite/client-runtime/instances'
import { IconConfig } from '@amberite/contracts/engine'
import { randomIcon } from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import {
	backgroundOptions,
	getIconSymbolAsset,
} from '@amberite/ui/components/base/icon-editor-modal/editor-catalog'
import { renderIcon } from '@amberite/ui/components/base/icon-editor-modal/render-icon'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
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

/** An image the user picks as an icon, or null when none was picked. */
export class PickIcon extends Command.Service<PickIcon>()('playing/PickIcon', {
	success: Schema.NullOr(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) => () =>
				dialog
					.openFile({
						filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
					})
					.pipe(Effect.map((path) => path ?? null)),
		),
	)
}

/** The icon a copy of an instance gets in place of its source's. */
export const CopiedIcon = Schema.TaggedUnion({
	/** The source's own. */
	Same: {},
	None: {},
	Drawn: { config: IconConfig, symbolAsset: Schema.String },
	File: { path: Schema.String },
})
export type CopiedIcon = typeof CopiedIcon.Type

/** The icon on another background, so a copy can be told from its source, or the same icon. */
export const recoloured = (config: IconConfig | null): CopiedIcon => {
	const symbolAsset = config === null ? undefined : getIconSymbolAsset(config.symbol)
	if (config === null || symbolAsset === undefined) return CopiedIcon.cases.Same.make({})
	const others = backgroundOptions.filter(
		({ background }) =>
			!sameIcon(
				{ symbol: config.symbol, background },
				{ symbol: config.symbol, background: config.background },
			),
	)
	// @effect-diagnostics-next-line globalRandom:off -- picked in a component's `init`, which runs no Effect
	const { background } = others[Math.floor(Math.random() * others.length)] ?? config
	return CopiedIcon.cases.Drawn.make({
		config: { symbol: config.symbol, background: { ...background } },
		symbolAsset,
	})
}

/** Gives a copy its own icon once the engine lists it, which is moments after its install starts. */
export class SetCopiedIcon extends Command.Service<SetCopiedIcon>()('playing/SetCopiedIcon', {
	args: { instanceId: Schema.String, icon: CopiedIcon },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const context = yield* engines
			const engine = yield* Engine
			const fs = yield* FileSystem.FileSystem
			const failed = (error: { readonly message: string }) =>
				new ActionFailed({ reason: error.message })
			return ({ instanceId, icon }) =>
				Effect.gen(function* () {
					if (icon._tag === 'Same') return
					const listed = yield* engine.WatchInstances().pipe(
						Stream.filter((instances) => instances.some(({ id }) => id === instanceId)),
						Stream.runHead,
						Effect.timeoutOption('10 seconds'),
						Effect.mapError(failed),
					)
					// An install that failed first has no instance; the download manager says so.
					if (Option.isNone(listed)) return
					yield* CopiedIcon.match(icon, {
						Same: () => Effect.void,
						None: () =>
							engine
								.RemoveInstanceIcon({ instanceId })
								.pipe(Effect.catchTags({ NoIcon: () => Effect.void }), Effect.mapError(failed)),
						Drawn: ({ config, symbolAsset }) => saveIcon(local, instanceId, config, symbolAsset),
						File: ({ path }) =>
							fs.readFile(path).pipe(
								Effect.flatMap((image) => engine.SetInstanceIcon({ instanceId, image })),
								Effect.mapError(failed),
							),
					})
				}).pipe(Effect.provide(context))
		}),
	)
}
