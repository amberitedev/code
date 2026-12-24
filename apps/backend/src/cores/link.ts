import {
	type CoreMessage,
	type Dialer,
	Introduced,
	type PullOrder,
	type ReachedCore,
} from '@amberite/contracts/backend'
import { D1Client } from '@effect/sql-d1/D1Client'
import { DurableObject } from 'cloudflare:workers'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { SecureRandom } from 'effect/crypto'
import { Headers } from 'effect/http'

import { listedCoreFor, tokenOf } from '../common/auth'
import { Bindings, run } from '../common/services'
import { nowIso } from '../common/time'
import { holders } from '../sharing/pool'
import { accountChanged } from '../social/socket'
import { pullTicket } from './tickets'
import type { Env } from '../common/types'

/** How long a Core may take to answer an introduction. It asks a STUN server first. */
const ANSWER_MS = 5000

type Candidates = ReachedCore['candidates']

const readIntroduced = Schema.decodeUnknownOption(Schema.fromJsonString(Introduced))

/**
 * Where a signed-in Core waits to be introduced, one object per Core, on a WebSocket it holds while
 * it runs. The runtime answers its pings, so the object stays hibernated and a waiting Core costs
 * nothing. No address is ever stored.
 */
export class CoreLink extends DurableObject<Env> {
	/** Introductions the Core has not answered yet. Lost with the object, and so are their callers. */
	private waiting = new Map<string, (answer: Candidates) => void>()

	/** The Core connects. An older socket of the same Core is one it lost, and goes. */
	fetch(): Response {
		for (const old of this.ctx.getWebSockets()) old.close(1000, 'Replaced')
		const pair = new WebSocketPair()
		this.ctx.acceptWebSocket(pair[1])
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	/** Sends the Core `message`. False when it is off. */
	private send(message: CoreMessage): boolean {
		const text = JSON.stringify(message)
		// A socket the Core replaced may still be closing, and sending on it throws.
		let sent = false
		for (const socket of this.ctx.getWebSockets()) {
			try {
				socket.send(text)
				sent = true
			} catch {
				continue
			}
		}
		return sent
	}

	/** Tell the Core about `dialer` and answer with where the Core is, or null when it is off. */
	async introduce(dialer: Dialer): Promise<Candidates> {
		const request = SecureRandom.uuidV4Unsafe()
		if (!this.send({ _tag: 'Introduction', request, dialer })) return null
		const answered = Effect.callback<Candidates>((resume) => {
			this.waiting.set(request, (answer) => resume(Effect.succeed(answer)))
			return Effect.sync(() => this.waiting.delete(request))
		}).pipe(Effect.timeoutOption(ANSWER_MS), Effect.map(Option.getOrElse(() => null)))
		return Effect.runPromise(answered)
	}

	/** Tells the Core to ask who may play again. One that is off asks when it next connects. */
	playersChanged(): void {
		this.send({ _tag: 'PlayersChanged' })
	}

	/** Tells the Core to copy versions. One that is off is told at its next full storage report. */
	pull(orders: readonly PullOrder[]): void {
		this.send({ _tag: 'Pull', orders })
	}

	webSocketMessage(_socket: WebSocket, raw: string | ArrayBuffer): void {
		if (typeof raw !== 'string') return
		Option.map(readIntroduced(raw), (answer) =>
			this.waiting.get(answer.request)?.(answer.candidates),
		)
	}

	/** The Core was removed from its account: drop its link, so it learns at once. */
	unlink(): void {
		for (const socket of this.ctx.getWebSockets()) socket.close(1000, 'Removed')
		for (const answer of this.waiting.values()) answer(null)
	}

	webSocketClose(socket: WebSocket): void {
		this.gone(socket)
		socket.close()
	}

	webSocketError(socket: WebSocket): void {
		this.gone(socket)
	}

	/** Nobody is left to answer once the Core's last socket is gone. */
	private gone(lost: WebSocket): void {
		const open = this.ctx
			.getWebSockets()
			.some((socket) => socket !== lost && socket.readyState === WebSocket.OPEN)
		if (open) return
		for (const answer of this.waiting.values()) answer(null)
	}
}

/** A call to a Durable Object whose failure is logged and nothing more. */
export const loggedOnly = (what: string, call: () => Promise<unknown>) =>
	Effect.promise(call).pipe(
		Effect.catchCause((cause) => Effect.logWarning(what, Cause.squash(cause))),
	)

/**
 * Tells Cores that who may play on their servers changed. A failure is only logged: the
 * Core asks again when it next connects.
 */
export const playersChanged = Effect.fn('cores.link.playersChanged')(function* (
	coreIds: readonly string[],
) {
	const env = yield* Bindings
	yield* Effect.forEach(
		new Set(coreIds),
		(id) =>
			loggedOnly('Could not tell a Core that its players changed', () =>
				env.CORE_LINK.getByName(id).playersChanged(),
			),
		{ concurrency: 'unbounded', discard: true },
	)
})

/** The Cores `userId` owns or plays on. */
export const coresPlayedBy = (sql: D1Client, userId: string) =>
	sql<{
		core_id: string
	}>`SELECT id AS core_id FROM cores WHERE owner_id = ${userId} UNION SELECT core_id FROM hosted_server_players WHERE user_id = ${userId}`

/** {@link playersChanged} for a user whose linked Minecraft accounts changed. */
export const accountsChanged = Effect.fn('cores.link.accountsChanged')(function* (userId: string) {
	const cores = yield* Effect.orDie(coresPlayedBy(yield* D1Client, userId))
	yield* playersChanged(cores.map(({ core_id }) => core_id))
})

/** Tells `replica` to copy the version `hash` from `home`, which has just confirmed it. */
export const offerPull = Effect.fn('cores.link.offerPull')(
	function* (replica: string, home: string, hash: string) {
		const env = yield* Bindings
		const [source] = yield* holders([home])
		if (!source) return
		const ticket = yield* pullTicket(replica, hash, source)
		yield* Effect.promise(() => env.CORE_LINK.getByName(replica).pull([{ root: hash, ticket }]))
	},
	Effect.catchCause((cause) =>
		Effect.logWarning('Could not tell a Core to copy a version', Cause.squash(cause)),
	),
)

/**
 * Core, signed in: the WebSocket it is introduced to dialers on. Its owner's Apps hear of it, so
 * one that gave up on the Core while it had none tries again.
 */
export const linkCore = Effect.fn('cores.link.linkCore')(function* (request: Request) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	const core = yield* listedCoreFor(tokenOf(Headers.fromInput(request.headers)))
	const env = yield* Bindings
	const linked = yield* Effect.promise(() => env.CORE_LINK.getByName(core.id).fetch(request))
	yield* run`UPDATE cores SET last_seen = ${yield* nowIso} WHERE id = ${core.id}`
	yield* accountChanged(core.owner_id, ['cores'])
	return linked
})
