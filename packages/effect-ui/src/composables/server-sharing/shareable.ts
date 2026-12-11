import type { Server } from '@amberite/contracts/core'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import { makeQuestion } from '../../providers/question.ts'

const serverSchema = Schema.declare(
	(input: unknown): input is Server => typeof input === 'object' && input !== null,
)

/**
 * Asks the owner to unlink the server's uploaded modpack before sharing (`ShareUnlinkPrompt`).
 * Resolves true once they confirm, false if dismissed.
 */
export const shareUnlinkPrompt = makeQuestion<Server, boolean>('ShareUnlinkPrompt', false)

export class AskShareUnlink extends Command.Service<AskShareUnlink>()('ui/AskShareUnlink', {
	args: { server: serverSchema },
	success: Schema.Boolean,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			shareUnlinkPrompt.asker,
			(ask) =>
				({ server }) =>
					ask(server),
		),
	)
}

/** Unlinks an uploaded modpack on a Core server (`instanceContent.UnlinkModpack`). Provided by app-ui. */
export class UnlinkServerModpack extends Command.Service<UnlinkServerModpack>()(
	'ui/server-sharing/UnlinkServerModpack',
	{
		args: { serverId: Schema.String },
		error: ApiCallError,
	},
) {}

/** The owner kept the uploaded modpack, so the server was not shared. */
export class ShareUnlinkDeclined extends Error {}

/**
 * Makes `server` shareable. A share cannot carry an uploaded `.mrpack`, so once the owner confirms
 * it is unlinked. Every way to share a server calls this first. Resolves whether it unlinked one;
 * fails with {@link ShareUnlinkDeclined} when the owner keeps the pack.
 */
export function ensureShareable<E, R1, R2>(
	server: Server,
	ask: (server: Server) => Effect.Effect<boolean, never, R1>,
	unlink: (serverId: string) => Effect.Effect<void, E, R2>,
): Effect.Effect<boolean, ShareUnlinkDeclined | E, R1 | R2> {
	return Effect.gen(function* () {
		if (!server.uploaded_modpack) return false
		const confirmed = yield* ask(server)
		if (!confirmed) return yield* Effect.fail(new ShareUnlinkDeclined())
		yield* unlink(server.server_id)
		return true
	})
}
