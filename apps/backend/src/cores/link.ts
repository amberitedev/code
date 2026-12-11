import {
	type Dialer,
	Introduced,
	type Introduction,
	type Listener,
} from '@amberite/contracts/schema/backend'
import { DurableObject } from 'cloudflare:workers'
import { Effect, Option, Schema } from 'effect'
import { Headers } from 'effect/http'

import { listedCoreFor, tokenOf } from '../common/auth'
import { Bindings } from '../common/services'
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
		const sockets = this.ctx.getWebSockets()
		if (!sockets.length) return null
		const request = crypto.randomUUID()
		const introduction: Introduction = { request, dialer }
		let giveUp: ReturnType<typeof setTimeout> | undefined
		const answered = new Promise<Listener | null>((resolve) => {
			this.waiting.set(request, resolve)
			giveUp = setTimeout(() => resolve(null), ANSWER_MS)
		})
		try {
			// A socket the Core replaced may still be closing; sending on it throws.
			let sent = 0
			for (const socket of sockets) {
				try {
					socket.send(JSON.stringify(introduction))
					sent++
				} catch {
					continue
				}
			}
			return sent ? await answered : null
		} finally {
			clearTimeout(giveUp)
			this.waiting.delete(request)
		}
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

/** Core, signed in: the WebSocket it is introduced to dialers on. */
export const linkCore = (request: Request) =>
	Effect.gen(function* () {
		if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
			return new Response('WebSocket required', { status: 426 })
		const core = yield* listedCoreFor(tokenOf(Headers.fromInput(request.headers)))
		const env = yield* Bindings
		return yield* Effect.promise(() => env.CORE_LINK.getByName(core.id).fetch(request))
	})
