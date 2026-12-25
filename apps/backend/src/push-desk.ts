import { DurableObject } from 'cloudflare:workers'

import type { Env } from './common/types'
import { answerRpc } from './rpc'

/**
 * Answers pushes, the one call whose cost grows with what it carries. The Worker passes a push on
 * unread, so it spends almost none of its own CPU limit, and the object spends its own.
 */
export class PushDesk extends DurableObject<Env> {
	fetch(request: Request): Promise<Response> {
		return answerRpc(request, (promise) => this.ctx.waitUntil(promise))
	}
}

/** Hands a push to the object of the caller's address, which Cloudflare keeps near them. */
export const callPushDesk = (request: Request, env: Env) =>
	env.PUSH_DESK.getByName(request.headers.get('cf-connecting-ip') ?? 'local').fetch(request)
