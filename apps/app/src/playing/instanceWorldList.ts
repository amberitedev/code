import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import {
	DesyncServerMode,
	DisplayStatus,
	ServerPackStatus,
	WorldKind,
} from '@amberite/contracts/engine'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Query } from 'effect/ui'

import { ActionFailed } from './commands.ts'
import { JumpServer } from './jumpIn.ts'
import { WorldWithIcon } from './worlds.ts'

const failed = (error: { readonly message: string }) => new ActionFailed({ reason: error.message })

/** The instance's worlds and servers, each icon as a URL the page can load, after each change. */
export class InstanceWorldList extends Query.StreamService<InstanceWorldList>()(
	'playing/InstanceWorldList',
	{ args: { instanceId: Schema.String }, success: Schema.Array(WorldWithIcon) },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const urls = yield* FileUrls.FileUrls
			return ({ instanceId }) =>
				engine.WatchInstanceWorlds({ instanceId }).pipe(
					Stream.map((worlds) =>
						worlds.map((world) => ({
							...world,
							iconUrl:
								world.icon === null || /^(https?|data):/.test(world.icon)
									? world.icon
									: urls.url(world.icon),
						})),
					),
					Stream.tapError((error) => Effect.logWarning('Lost the worlds', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				)
		}),
	)
}

/** Reads the instance's worlds again, and pings its servers. */
export class RefreshInstanceWorlds extends Command.Service<RefreshInstanceWorlds>()(
	'playing/RefreshInstanceWorlds',
	{
		args: { instanceId: Schema.String },
		invalidates: (args) => [InstanceWorldList.entry(args), JumpServer],
	},
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

const serverFields = {
	instanceId: Schema.String,
	name: Schema.String,
	address: Schema.String,
	packStatus: ServerPackStatus,
}

/** Adds a server to the end of the instance's list, and answers its place. */
export class AddServer extends Command.Service<AddServer>()('playing/AddServer', {
	args: serverFields,
	success: Schema.Number,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (server) =>
				engine
					.AddInstanceServer({ ...server, projectId: null, contentKind: null })
					.pipe(Effect.mapError(failed)),
		),
	)
}

/** Saves a server's changes. `displayStatus` is set when that changed too. */
export class EditServer extends Command.Service<EditServer>()('playing/EditServer', {
	args: {
		...serverFields,
		index: Schema.Number,
		displayStatus: Schema.optional(DisplayStatus),
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) =>
			Effect.fn('EditServer')(function* ({ displayStatus, ...server }) {
				yield* engine.EditInstanceServer(server)
				if (displayStatus !== undefined)
					yield* engine.SetWorldDisplayStatus({
						instanceId: server.instanceId,
						worldType: 'server',
						worldId: server.address,
						displayStatus,
					})
			}, Effect.mapError(failed)),
		),
	)
}

/** Saves a singleplayer world's changes. `displayStatus` is set when that changed too. */
export class EditWorld extends Command.Service<EditWorld>()('playing/EditWorld', {
	args: {
		instanceId: Schema.String,
		world: Schema.String,
		name: Schema.String,
		resetIcon: Schema.Boolean,
		displayStatus: Schema.optional(DisplayStatus),
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) =>
			Effect.fn('EditWorld')(function* ({ instanceId, world, name, resetIcon, displayStatus }) {
				yield* engine.RenameWorld({ instanceId, world, name })
				if (resetIcon) yield* engine.ResetWorldIcon({ instanceId, world })
				if (displayStatus !== undefined)
					yield* engine.SetWorldDisplayStatus({
						instanceId,
						worldType: 'singleplayer',
						worldId: world,
						displayStatus,
					})
			}, Effect.mapError(failed)),
		),
	)
}

/**
 * Deletes a singleplayer world's folder, or takes a server off the list: a synced one off every
 * instance's, unless `onlyHere` first stops this instance's syncing.
 */
export class RemoveWorld extends Command.Service<RemoveWorld>()('playing/RemoveWorld', {
	args: { instanceId: Schema.String, world: WorldKind, onlyHere: Schema.Boolean },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const desktop = yield* Desktop
			return Effect.fn('RemoveWorld')(function* ({ instanceId, world, onlyHere }) {
				if (world._tag === 'Singleplayer')
					return yield* engine.DeleteWorld({ instanceId, world: world.path })
				if (onlyHere) yield* desktop.StopSyncingServers({ instanceId })
				yield* engine.RemoveInstanceServer({ instanceId, index: world.index })
			}, Effect.mapError(failed))
		}),
	)
}

/** Stops syncing one server, which stays in this instance. `mode` says what the others do. */
export class DesyncServer extends Command.Service<DesyncServer>()('playing/DesyncServer', {
	args: { instanceId: Schema.String, serverId: Schema.String, mode: DesyncServerMode },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (args) => engine.DesyncInstanceServer(args).pipe(Effect.mapError(failed)),
		),
	)
}

/** Puts a server project's own server in its instance's list, when it is not there. */
export class KeepProjectServer extends Command.Service<KeepProjectServer>()(
	'playing/KeepProjectServer',
	{
		args: { instanceId: Schema.String, name: Schema.String, address: Schema.String },
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (server) =>
				engine
					.EnsureManagedInstanceServer(server)
					.pipe(
						Effect.catch((error) =>
							Effect.logWarning("Could not add the project's server to the list", error),
						),
					),
		),
	)
}

export const InstanceWorldListLive = Layer.mergeAll(
	InstanceWorldList.layer,
	RefreshInstanceWorlds.layer,
	AddServer.layer,
	EditServer.layer,
	EditWorld.layer,
	RemoveWorld.layer,
	DesyncServer.layer,
	KeepProjectServer.layer,
)
