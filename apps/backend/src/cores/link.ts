import {
	type CoreMessage,
	type Dialer,
	Introduced,
	type ReachedCore,
	type StorageAnswer,
} from '@amberite/contracts/backend'
import { DurableObject } from 'cloudflare:workers'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { SecureRandom } from 'effect/crypto'
import { Headers } from 'effect/http'

import { listedCoreFor, tokenOf } from '../common/auth'
import { Bindings, run } from '../common/services'
import { nowIso } from '../common/time'
import { accountChanged } from '../social/socket'
import { orderMissed } from './orders'
import type { Env } from '../common/types'

/** How long a Core may take to answer an introduction. It asks a STUN server first. */
const ANSWER_MS = 5000

type Candidates = ReachedCore['candidates']

const readIntroduced = Schema.decodeUnknownOption(Schema.fromJsonString(Introduced))

/**
 * Where a signed-in Core waits to be introduced and to hear what to store, one object per Core, on a
 * WebSocket it holds while it runs. The runtime answers its pings, so the object stays hibernated and a waiting Core costs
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

	/** Tells the Core what to drop and copy. False when it is off. */
	order(orders: StorageAnswer): boolean {
		return this.send({ _tag: 'Store', ...orders })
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

/**
 * Core, signed in: the WebSocket it is introduced to dialers on and told what to store. Its owner's
 * Apps hear of it, so one that gave up on the Core while it had none tries again.
 */
export const linkCore = Effect.fn('cores.link.linkCore')(function* (request: Request) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	const core = yield* listedCoreFor(tokenOf(Headers.fromInput(request.headers)))
	const env = yield* Bindings
	const linked = yield* Effect.promise(() => env.CORE_LINK.getByName(core.id).fetch(request))
	yield* run`UPDATE cores SET last_seen = ${yield* nowIso} WHERE id = ${core.id}`
	yield* Effect.all([accountChanged(core.owner_id, ['cores']), orderMissed(core.id)], {
		concurrency: 'unbounded',
		discard: true,
	})
	return linked
})
