import { Cores } from '@amberite/client-runtime/core'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Query } from 'effect/ui'

import { onCore } from './onCore.ts'

/**
 * The bytes of a server's own folder, without its backups and the mods it shares with other
 * servers. A Core measures every server's for it, so this is kept for a while.
 */
export class ServerStorage extends Query.Service<ServerStorage>()('servers/ServerStorage', {
	args: { coreId: Schema.String, serverId: Schema.String },
	success: Schema.NullOr(Schema.Number),
	error: Schema.String,
	// For a switch between tabs. No first start makes a world in less.
	staleTime: '10 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }) =>
					onCore(cores, coreId, (core) => core.GetDiskUsage()).pipe(
						Effect.map(({ servers }) => {
							const usage = servers.find(({ id }) => id === serverId)
							return usage === undefined ? null : usage.world + usage.otherFiles
						}),
						Effect.mapError((error) => error.message),
					),
		),
	)
}

/** Has the Core measure a server again, such as once its first start has made its world. */
export class MeasureStorage extends Command.Service<MeasureStorage>()('servers/MeasureStorage', {
	args: { coreId: Schema.String, serverId: Schema.String },
	invalidates: (server) => [ServerStorage.entry(server)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}
