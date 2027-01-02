/** What every part of a Core's own contract shares: who may call it, and its servers' errors. */
import * as Schema from 'effect/Schema'

import { Forbidden, SessionEnded } from '../engine/shared'
import { FreshTicketNeeded } from '../settings'

/** Every Core call but `CheckHealth` and `SignIn` answers its owner only. */
export const owner = [SessionEnded, Forbidden] as const

/**
 * A dangerous call, such as deleting a server or ending another device's session, also needs a
 * fresh ticket from another device, in the `x-amberite-ticket` header. The local CLI needs none.
 */
export const dangerous = [...owner, FreshTicketNeeded] as const

/** The header a dangerous call's fresh ticket travels in. */
export const TICKET_HEADER = 'x-amberite-ticket'

/** No server by this id on the Core. Anyone but the owner is told this about every server. */
export class ServerNotFound extends Schema.TaggedError<ServerNotFound>()('ServerNotFound', {
	serverId: Schema.String,
}) {
	override get message(): string {
		return `There is no server ${this.serverId}.`
	}
}

/** A call on one server: its owner's, and the server exists. */
export const onServer = [...owner, ServerNotFound] as const

/** Why a server cannot do what was asked right now. */
export const ServerState = Schema.Literals([
	'running',
	'notRunning',
	/** Whether it runs, and then it counts as running, or which process it is, and then it cannot be killed. */
	'cannotTell',
	'starting',
	'installing',
	'backingUp',
	/** A running server was told, and did not do it. */
	'unconfirmed',
])
export type ServerState = typeof ServerState.Type

const busy: Record<ServerState, string> = {
	running: 'Stop the server first.',
	notRunning: 'The server is not running.',
	cannotTell:
		'The Core lost track of the process of this server, so nothing may change it until it ends. Stop it, or restart the computer that the Core runs on.',
	starting: 'The server is still starting.',
	installing:
		'An install of the server is not done. Wait for it, or retry or cancel it if it failed.',
	backingUp: 'A backup is copying the server. Try again once it is done.',
	unconfirmed: 'Minecraft has not done it. Try again in a moment.',
}

/** The server is in a state that does not allow the call, such as deleting one that runs. */
export class ServerBusy extends Schema.TaggedError<ServerBusy>()('ServerBusy', {
	serverId: Schema.String,
	state: ServerState,
}) {
	override get message(): string {
		return busy[this.state]
	}
}

/** No server starts before the owner accepts the Minecraft EULA. */
export class EulaNotAccepted extends Schema.TaggedError<EulaNotAccepted>()('EulaNotAccepted', {}) {
	override get message(): string {
		return 'Accept the Minecraft EULA first.'
	}
}

/** Every port the Core gives servers is taken. */
export class NoPorts extends Schema.TaggedError<NoPorts>()('NoPorts', {}) {
	override get message(): string {
		return 'The Core is out of server ports.'
	}
}

/** The server's Java did not start. */
export class StartFailed extends Schema.TaggedError<StartFailed>()('StartFailed', {
	serverId: Schema.String,
	/** What the Core saw, such as the missing Java. */
	detail: Schema.String,
}) {
	override get message(): string {
		return `The server did not start: ${this.detail}`
	}
}

/** A name, such as a server's or a backup's, that is empty or longer than 64 characters. */
export class InvalidName extends Schema.TaggedError<InvalidName>()('InvalidName', {}) {
	override get message(): string {
		return 'A name has 1 to 64 characters.'
	}
}
