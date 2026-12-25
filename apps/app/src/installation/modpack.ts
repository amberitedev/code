import { Where } from '@amberite/client-runtime/instances'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { PackLocation } from '@amberite/contracts/engine'
import { Dialog } from '@rsfx/platform-tauri/Dialog'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { outlivePage } from '../outlivePage.ts'
import { ActionFailed } from '../playing/commands.ts'

const At = { where: Where, instanceId: Schema.String }

const explain = Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
	Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
)

/** Stops following the modpack; its files stay as the instance's own. */
export class UnlinkModpack extends Command.Service<UnlinkModpack>()('installation/UnlinkModpack', {
	args: At,
	error: ActionFailed,
	invalidates: () => [LinkedModpackTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId }) =>
					onEngine(where, (engine) => engine.UnlinkModpack({ instanceId })).pipe(
						Effect.asVoid,
						outlivePage,
						explain,
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Starts installing a modpack over the instance's own, which the download manager follows. `reset`
 * removes what was added on top of the pack first, all but locked files.
 */
export class InstallModpackOver extends Command.Service<InstallModpackOver>()(
	'installation/InstallModpackOver',
	{
		args: { ...At, location: PackLocation, reset: Schema.Boolean },
		error: ActionFailed,
		invalidates: () => [LinkedModpackTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, location, reset }) =>
					onEngine(where, (engine) =>
						Effect.gen(function* () {
							const rows = reset
								? yield* engine.WatchContent({ instanceId }).pipe(Stream.runHead)
								: Option.none()
							for (const { path, source_kind, locked } of Option.getOrElse(rows, () => []))
								if (source_kind === 'local' && !locked)
									yield* engine.RemoveProject({ instanceId, projectPath: path })
							yield* engine.InstallPackToExistingInstanceDiscard({
								runId: uuidV4Unsafe(),
								instanceId,
								location,
							})
						}),
					).pipe(Effect.asVoid, explain, Effect.provideContext(context)),
		),
	)
}

/** An `.mrpack` the user picks, or null when none was picked. */
export class PickModpackFile extends Command.Service<PickModpackFile>()(
	'installation/PickModpackFile',
	{ success: Schema.NullOr(Schema.String) },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog,
			(dialog) => () =>
				dialog
					.openFile({ filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }] })
					.pipe(Effect.map((path) => path ?? null)),
		),
	)
}
