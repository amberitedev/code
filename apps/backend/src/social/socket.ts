import {
	FriendsClientMessage,
	FriendsServerMessage,
	type UserStatus,
} from '@amberite/contracts/backend'
import { DurableObject } from 'cloudflare:workers'
import { iso, nowMillis } from '../common/time'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Headers as HttpHeaders } from 'effect/http'

import { accountFor, tokenOf } from '../common/auth'
import { activityHidden } from './preferences'
import { all, Bindings, requestServices, run, type Services } from '../common/services'
import type { Env } from '../common/types'

/** What each socket keeps through hibernation. */
type Connection = {
	userId: string
	sessionId: string
	expires: string
	presence: UserStatus
	/** The account shows its friends nothing of its presence. */
	hidden: boolean
}

const encodeMessage = Schema.encodeSync(
	Schema.fromJsonString(Schema.toCodecJson(FriendsServerMessage)),
)
const decodeMessage = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.toCodecJson(FriendsClientMessage)),
)

/**
 * One object per account keeps all its installations online through Worker hibernation. A socket
 * is trusted until its session's expiry, checked in memory; revoking a session early calls
 * `revalidateSessions`. While it has a socket its account is in `online_accounts`, so a presence
 * change calls only the objects of friends who are online.
 */
export class FriendsHub extends DurableObject<Env> {
	/** The last change of the account's activity setting, for a socket opening meanwhile. */
	private activityChange: { readonly hidden: boolean } | null = null

	async fetch(request: Request): Promise<Response> {
		const changeBefore = this.activityChange
		const account = await this.run(accountFor(tokenOf(HttpHeaders.fromInput(request.headers))))
		const pair = new WebSocketPair()
		const connection: Connection = {
			userId: account.id,
			sessionId: account.session_id,
			expires: account.expires,
			presence: { userId: account.id, profileName: null, lastUpdate: iso(nowMillis()) },
			hidden:
				this.activityChange !== null && this.activityChange !== changeBefore
					? this.activityChange.hidden
					: activityHidden(account),
		}
		pair[1].serializeAttachment(connection)
		// Accepted before the account is listed online, so a friend who finds it there is heard.
		this.ctx.acceptWebSocket(pair[1])
		await this.scheduleExpiry()
		await this.run(setOnline(account.id))
		// The same call that tells each friend this account is online answers with their presence.
		const statuses = await this.broadcast(account.id)
		pair[1].send(encodeMessage({ _tag: 'FriendStatuses', statuses }))
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	/**
	 * This account's presence as its friends see it: null when it is offline or hides it. One hidden
	 * socket is enough, as a change that failed halfway leaves the older ones shown.
	 */
	status(): UserStatus | null {
		const connections = this.online().map(attachment)
		return connections.some(({ hidden }) => hidden) ? null : (connections[0]?.presence ?? null)
	}

	/** The account `userId` began or stopped hiding its activity: its friends see it go or come. */
	async hideActivity(userId: string, hidden: boolean): Promise<void> {
		this.activityChange = { hidden }
		const sockets = this.online()
		if (!sockets.length) return
		for (const socket of sockets) socket.serializeAttachment({ ...attachment(socket), hidden })
		await this.broadcast(userId, { _tag: 'UserOffline', id: userId })
	}

	/** Sends each message to every online installation of this account. */
	notify(...messages: FriendsServerMessage[]): void {
		const sockets = this.online()
		if (!sockets.length) return
		const texts = messages.map((message) => encodeMessage(message))
		for (const socket of sockets) for (const text of texts) socket.send(text)
	}

	/**
	 * A friend's presence changed: passes it on and answers with the presence of this account,
	 * `userId`. A friend who hides theirs only asks, with no message. An account with no socket left
	 * is still listed when a deploy dropped its sockets without a close event, so it takes itself off.
	 */
	async friendPresence(
		userId: string,
		message: FriendsServerMessage | null,
	): Promise<UserStatus | null> {
		if (message) this.notify(message)
		if (!this.online().length) await this.takeOffline(userId)
		return this.status()
	}

	async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
		const connection = attachment(socket)
		if (Date.parse(connection.expires) <= nowMillis()) {
			socket.close(4001, 'Session expired')
			return
		}
		if (typeof raw !== 'string' || raw.length > 4096) {
			socket.close(1009, 'Invalid message')
			return
		}
		const message = decodeMessage(raw)
		if (Option.isNone(message)) {
			socket.close(1007, 'Invalid message')
			return
		}
		const { profileName } = message.value
		if (profileName !== null && profileName.length > 256) return
		connection.presence = {
			userId: connection.userId,
			profileName,
			lastUpdate: iso(nowMillis()),
		}
		socket.serializeAttachment(connection)
		if (!connection.hidden) await this.broadcast(connection.userId)
	}

	async webSocketClose(socket: WebSocket): Promise<void> {
		const connection = attachment(socket)
		socket.close()
		if (!this.online().length) await this.wentOffline(connection)
	}

	async webSocketError(socket: WebSocket): Promise<void> {
		await this.webSocketClose(socket)
	}

	/** Set for the earliest session expiry: closes the installations whose session ended. */
	async alarm(): Promise<void> {
		const now = nowMillis()
		const expired = this.ctx
			.getWebSockets()
			.filter(
				(socket) =>
					socket.readyState === WebSocket.OPEN && Date.parse(attachment(socket).expires) <= now,
			)
		for (const socket of expired) socket.close(4001, 'Session expired')
		if (expired[0] && !this.online().length) await this.wentOffline(attachment(expired[0]))
		await this.scheduleExpiry()
	}

	/** Closes the installations whose session was revoked, including idle hibernating sockets. */
	async revalidateSessions(): Promise<void> {
		const sockets = this.online()
		if (!sockets.length) return
		const results = await this.run(
			all<{
				id: string
			}>`SELECT id FROM sessions WHERE id IN (SELECT value FROM json_each(${JSON.stringify(sockets.map((socket) => attachment(socket).sessionId))})) AND expires > ${iso(nowMillis())}`,
		)
		const live = new Set(results.map((row) => row.id))
		const revoked = sockets.filter((socket) => !live.has(attachment(socket).sessionId))
		for (const socket of revoked) socket.close(4001, 'Session expired')
		if (revoked[0] && !this.online().length) await this.wentOffline(attachment(revoked[0]))
	}

	private run<A, E>(effect: Effect.Effect<A, E, Services>): Promise<A> {
		return Effect.runPromise(
			effect.pipe(
				Effect.provide(requestServices(this.env, (promise) => this.ctx.waitUntil(promise))),
			),
		)
	}

	/** Open sockets whose session has not expired. */
	private online(): WebSocket[] {
		const now = nowMillis()
		return this.ctx
			.getWebSockets()
			.filter(
				(socket) =>
					socket.readyState === WebSocket.OPEN && Date.parse(attachment(socket).expires) > now,
			)
	}

	private async wentOffline({ userId, hidden }: Connection): Promise<void> {
		await this.takeOffline(userId)
		if (hidden || this.online().length) return
		await this.broadcast(userId, { _tag: 'UserOffline', id: userId })
	}

	private async takeOffline(userId: string): Promise<void> {
		await this.run(run`DELETE FROM online_accounts WHERE user_id = ${userId}`)
		// An installation that connected meanwhile may have listed the account before the delete.
		if (this.online().length) await this.run(setOnline(userId))
	}

	/**
	 * Sends every friend online this account's presence, or `gone` when it shows none, and returns
	 * each one's own. The presence is read once the friends are known, so a change of the activity
	 * setting meanwhile counts.
	 */
	private async broadcast(
		userId: string,
		gone: FriendsServerMessage | null = null,
	): Promise<UserStatus[]> {
		const friends = await this.run(onlineFriends(userId))
		const status = this.status()
		const message: FriendsServerMessage | null = status ? { _tag: 'StatusUpdate', status } : gone
		const statuses = await Promise.all(
			friends.map((id) => this.env.FRIENDS.getByName(id).friendPresence(id, message)),
		)
		return statuses.filter((status) => status !== null)
	}

	private async scheduleExpiry(): Promise<void> {
		const expiries = this.online().map((socket) => Date.parse(attachment(socket).expires))
		if (expiries.length) await this.ctx.storage.setAlarm(Math.min(...expiries))
	}
}

function attachment(socket: WebSocket): Connection {
	return socket.deserializeAttachment() as Connection
}

const setOnline = (userId: string) =>
	run`INSERT OR IGNORE INTO online_accounts (user_id) VALUES (${userId})`

const onlineFriends = (userId: string) =>
	all<{
		id: string
	}>`SELECT o.user_id AS id FROM friends f JOIN online_accounts o ON o.user_id = CASE WHEN f.user_id = ${userId} THEN f.friend_id ELSE f.user_id END WHERE f.accepted = 1 AND (f.user_id = ${userId} OR f.friend_id = ${userId})`.pipe(
		Effect.map((rows) => rows.map((row) => row.id)),
	)

/**
 * Sends `messages` to the online Apps of `userId`. A failure is logged, not raised: persisted
 * state remains authoritative if a live connection disappears.
 */
export const notifyUser = (userId: string, ...messages: FriendsServerMessage[]) =>
	Effect.flatMap(Bindings, (env) =>
		Effect.promise(() => env.FRIENDS.getByName(userId).notify(...messages)),
	).pipe(
		Effect.catchCause((cause) => Effect.logError('Live notification failed', Cause.squash(cause))),
	)

/** Hands the App's socket to its account's `FriendsHub`. */
export const friendsSocket = Effect.fn('social.socket.friendsSocket')(function* (request: Request) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	const code = new URL(request.url).searchParams.get('code') ?? ''
	const account = yield* accountFor(code)
	const headers = new Headers(request.headers)
	headers.set('authorization', `Bearer ${code}`)
	const env = yield* Bindings
	return yield* Effect.promise(() =>
		env.FRIENDS.getByName(account.id).fetch(new Request(request, { headers })),
	)
})
