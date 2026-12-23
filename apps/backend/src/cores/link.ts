import {
	type Dialer,
	Introduced,
	type LinkMessage,
	type Listener,
} from '@amberite/contracts/backend'
import { DurableObject } from 'cloudflare:workers'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { SecureRandom } from 'effect/crypto'
import { Headers } from 'effect/http'

import { listedCoreFor, tokenOf } from '../common/auth'
import { all, Bindings } from '../common/services'
import type { Env } from '../common/types'

/** How long a Core may take to answer an introduction. It asks a STUN server first. */
const ANSWER_MS = 5000

const readIntroduced = Schema.decodeUnknownOption(Schema.fromJsonString(Introduced))

/**
 * Where a signed-in Core waits to be introduced, one object per Core. The Core holds a WebSocket
 * here for as long as it runs. Nothing is sent on it until someone wants to connect, and the
 * runtime answers the Core's pings itself, so the object stays hibernated and a waiting Core costs
 * nothing. An introduction is one message each way, and no address is ever stored.
 */
export class CoreLink extends DurableObject<Env> {
	/** Introductions the Core has not answered yet. Lost with the object, and so are their callers. */
	private waiting = new Map<string, (answer: Listener | null) => void>()

	/** The Core connects. An older socket of the same Core is one it lost, and goes. */
	fetch(): Response {
		for (const old of this.ctx.getWebSockets()) old.close(1000, 'Replaced')
		const pair = new WebSocketPair()
		this.ctx.acceptWebSocket(pair[1])
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	/** Tell the Core about `dialer` and answer with where the Core is, or null when it is off. */
	async introduce(dialer: Dialer): Promise<Listener | null> {
		const request = SecureRandom.uuidV4Unsafe()
		if (!this.send({ _tag: 'Introduction', request, dialer })) return null
		const answered = Effect.callback<Listener | null>((resume) => {
			this.waiting.set(request, (answer) => resume(Effect.succeed(answer)))
			return Effect.sync(() => this.waiting.delete(request))
		}).pipe(Effect.timeoutOption(ANSWER_MS), Effect.map(Option.getOrElse(() => null)))
		return Effect.runPromise(answered)
	}

	/** Tell the Core to ask who may play again. One that is off asks when it next connects. */
	playersChanged(): void {
		this.send({ _tag: 'PlayersChanged' })
	}

	/** Whether a socket took the message. One the Core replaced may still be closing, and throws. */
	private send(message: LinkMessage): boolean {
		let sent = false
		for (const socket of this.ctx.getWebSockets()) {
			try {
				socket.send(JSON.stringify(message))
				sent = true
			} catch {
				continue
			}
		}
		return sent
	}

	webSocketMessage(_socket: WebSocket, raw: string | ArrayBuffer): void {
		if (typeof raw !== 'string') return
		Option.map(readIntroduced(raw), (answer) =>
			this.waiting.get(answer.request)?.({ candidates: answer.candidates }),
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
export const coresPlayedBy = (userId: string) =>
	Effect.map(
		all<{
			id: string
		}>`SELECT id FROM cores WHERE owner_id = ${userId} UNION SELECT core_id FROM hosted_server_players WHERE user_id = ${userId}`,
		(rows) => rows.map(({ id }) => id),
	)

/** {@link playersChanged} for a user whose linked Minecraft accounts changed. */
export const accountsChanged = (userId: string) =>
	Effect.flatMap(coresPlayedBy(userId), playersChanged)

/** Core, signed in: the WebSocket it is introduced to dialers on. */
export const linkCore = Effect.fn('cores.link.linkCore')(function* (request: Request) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	const core = yield* listedCoreFor(tokenOf(Headers.fromInput(request.headers)))
	const env = yield* Bindings
	return yield* Effect.promise(() => env.CORE_LINK.getByName(core.id).fetch(request))
})
