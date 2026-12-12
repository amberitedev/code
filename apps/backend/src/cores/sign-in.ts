import { CodeExpired } from '@amberite/contracts/backend'
import { DurableObject } from 'cloudflare:workers'
import * as Effect from 'effect/Effect'
import { nowIso } from '../common/time'

import { invalidCredentials } from '../common/auth'
import { digest } from '../common/crypto'
import { Bindings, first } from '../common/services'
import type { Env } from '../common/types'

/**
 * Where a signed-out Core waits for its code to be approved, one object per Core. The Core holds a
 * WebSocket here instead of polling; approval sends `approved` and closes it, and the Core then
 * asks `/core/auth/poll` for the answer. Nothing else is sent, so the socket stays hibernated and
 * costs nothing while the Core waits.
 */
export class CoreSignIn extends DurableObject<Env> {
	fetch(): Response {
		const pair = new WebSocketPair()
		this.ctx.acceptWebSocket(pair[1])
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	/**
	 * The Core's code was approved: wake every socket it is waiting on. The message reaches it at
	 * once; a close alone can take seconds to arrive.
	 */
	approved(): void {
		for (const socket of this.ctx.getWebSockets()) {
			socket.send('approved')
			socket.close(1000, 'Approved')
		}
	}

	webSocketClose(socket: WebSocket): void {
		socket.close()
	}
}

/**
 * Core, signed out: wait for approval on a WebSocket, sent with the key from `RequestSignInCode`.
 * `CodeExpired` when the code is gone, like `PollSignIn`.
 */
export const waitForSignIn = Effect.fn('cores.sign-in.waitForSignIn')(function* (
	request: Request,
	key: string,
) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	if (!key.startsWith('amc_')) return yield* invalidCredentials()
	const pending = yield* first<{
		core_id: string
	}>`SELECT core_id FROM core_auth_codes WHERE key_hash = ${yield* Effect.promise(() => digest(key))} AND expires > ${yield* nowIso}`
	if (!pending) return yield* new CodeExpired({ message: 'That code has expired' })
	const env = yield* Bindings
	return yield* Effect.promise(() => env.CORE_SIGN_IN.getByName(pending.core_id).fetch(request))
})
