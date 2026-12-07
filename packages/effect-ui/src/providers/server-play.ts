import { Schema } from 'effect'
import { Command } from 'effect/ui'

export const ServerPlayTarget = Schema.Struct({
	serverId: Schema.String,
})
export type ServerPlayTarget = typeof ServerPlayTarget.Type

/** Launches play flow for a server (`provideServerPlay` / `injectServerPlay`). */
export class PlayServer extends Command.Service<PlayServer>()('ui/PlayServer', {
	args: ServerPlayTarget,
}) {}
