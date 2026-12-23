import { Cores } from '@amberite/client-runtime/core'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import type { ContentRow } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { ContentChange } from '../installation/IncompatibleContentModal.ts'
import { Installation } from '../installation/InstallationSettings.ts'
import { ActionFailed } from '../playing/commands.ts'
import { onCore } from './onCore.ts'

const At = { coreId: Schema.String, coreName: Schema.String, serverId: Schema.String }

const explain = Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
	Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
)

/**
 * The addons to turn off before a change. One from outside Modrinth cannot be checked against the
 * new game version, so `disableIncompatible` turns it off too.
 */
export const addonsToDisable = (
	rows: ReadonlyArray<ContentRow>,
	change: ContentChange,
	compatible: ReadonlySet<string>,
) =>
	change === 'keep'
		? []
		: rows.flatMap(({ path, server, version_id }) =>
				server === undefined ||
				(change === 'disableIncompatible' && version_id !== null && compatible.has(version_id))
					? []
					: (['server', 'player'] as const)
							.filter((side) => !server[side === 'server' ? 'disabled_server' : 'disabled_player'])
							.map((side) => ({ projectPath: path, side })),
			)

/** Installs another loader or game version on a stopped server, once `content` is turned off. */
export class ChangeInstallation extends Command.Service<ChangeInstallation>()(
	'servers/ChangeInstallation',
	{ args: { ...At, installation: Installation, content: ContentChange }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const modrinth = yield* Modrinth
			const context = yield* engines
			return ({ coreId, coreName, serverId, installation, content }) =>
				Effect.gen(function* () {
					if (content !== 'keep')
						yield* onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
							Effect.gen(function* () {
								const rows = Option.getOrElse(
									yield* engine.WatchContent({ instanceId: serverId }).pipe(Stream.runHead),
									() => [],
								)
								const ids = rows.flatMap((row) => row.version_id ?? [])
								const versions =
									content === 'disableAll' || ids.length === 0
										? []
										: yield* modrinth.api.versions.getVersions({ query: { ids } })
								const compatible = new Set(
									versions
										.filter(({ gameVersions }) => gameVersions.includes(installation.gameVersion))
										.map(({ id }) => id),
								)
								for (const addon of addonsToDisable(rows, content, compatible))
									yield* engine.SetSide({ instanceId: serverId, ...addon, enabled: false })
							}),
						)
					yield* onCore(cores, coreId, (core) => core.InstallLoader({ serverId, ...installation }))
				}).pipe(explain, Effect.provideContext(context))
		}),
	)
}

/**
 * Installs the server's pack again, or its loader when it follows no pack. Answers once done.
 */
export class RepairServer extends Command.Service<RepairServer>()('servers/RepairServer', {
	args: { ...At, loaderOnly: Schema.NullOr(Installation) },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const context = yield* engines
			return ({ coreId, coreName, serverId, loaderOnly }) =>
				(loaderOnly === null
					? onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
							engine.RepairContent({ instanceId: serverId }).pipe(Effect.asVoid),
						)
					: onCore(cores, coreId, (core) =>
							core.InstallLoader({ serverId, ...loaderOnly }).pipe(Effect.asVoid),
						)
				).pipe(explain, Effect.provideContext(context))
		}),
	)
}
