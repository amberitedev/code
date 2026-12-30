import {
	MainClientMessage,
	MainServerMessage,
	type ShareList,
	type UserStatus,
} from '@amberite/contracts/backend'
import { DurableObject } from 'cloudflare:workers'
import { iso, nowMillis } from '../common/time'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Headers as HttpHeaders } from 'effect/http'

import { accountFor, keepSessions, MOVES_UNDER, tokenOf } from '../common/auth'
import { listedShare } from '../sharing/read'
import { type AccountPart, accountParts, wholeAccount } from './account'
import { activityHidden } from '../social/preferences'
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
	/** When the App last asked for the whole account again. */
	refreshed: number
}

/** How long an account stays online with no App open, so its friends never hear of a reconnect. */
const AWAY_MS = 10_000

/** How often an App may ask for the whole account again. */
const REFRESH_MS = 60_000

/** When a session could not be kept, how long until its open socket tries again. */
const KEEP_AGAIN_MS = 60 * 60_000

/** The longest name of a game an App may send. */
const MAX_PROFILE = 256

const encodeMessage = Schema.encodeSync(
	Schema.fromJsonString(Schema.toCodecJson(MainServerMessage)),
)
const decodeMessage = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.toCodecJson(MainClientMessage)),
)

/**
 * One object per account keeps all its installations online through Worker hibernation. A socket
 * is trusted until its session's expiry, checked in memory and moved while it is open; revoking a
 * session early calls `revalidateSessions`. While it has a socket its account is in `online_accounts`, so a presence
 * change calls only the objects of friends who are online.
 */
export class AccountHub extends DurableObject<Env> {
	/** The last change of the account's activity setting, for a socket opening meanwhile. */
	private activityChange: { readonly hidden: boolean } | null = null

	/** How often the account or its sessions changed, for the same. */
	private changes = 0

	async fetch(request: Request): Promise<Response> {
		const changeBefore = this.activityChange
		const token = tokenOf(HttpHeaders.fromInput(request.headers))
		const account = await this.latest(() => this.run(accountFor(token)))
		const playing = new URL(request.url).searchParams.get('playing')
		const pair = new WebSocketPair()
		const connection: Connection = {
			userId: account.id,
			sessionId: account.session_id,
			expires: account.expires,
			presence: {
				userId: account.id,
				profileName: playing?.slice(0, MAX_PROFILE) || null,
				lastUpdate: iso(nowMillis()),
			},
			hidden:
				this.activityChange !== null && this.activityChange !== changeBefore
					? this.activityChange.hidden
					: activityHidden(account),
			refreshed: 0,
		}
		pair[1].serializeAttachment(connection)
		// Accepted before the account is listed online, so a friend who finds it there is heard.
		this.ctx.acceptWebSocket(pair[1])
		// Also takes back the alarm of an App that just left.
		await this.scheduleExpiry()
		await this.run(setOnline(account.id))
		// The same call that tells each friend this account is online answers with their presence.
		const [statuses, parts] = await Promise.all([
			this.broadcast(account.id),
			this.latest(() => this.run(wholeAccount(account.id))),
		])
		pair[1].send(encodeMessage({ _tag: 'AccountChanged', account: parts }))
		pair[1].send(encodeMessage({ _tag: 'FriendStatuses', statuses }))
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	/** What `read` finds of the account now: read again when the account changed meanwhile. */
	private async latest<A>(read: () => Promise<A>): Promise<A> {
		for (;;) {
			const before = this.changes
			const found = await read()
			if (this.changes === before) return found
		}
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
	private send(messages: readonly MainServerMessage[]): void {
		const sockets = this.online()
		if (!sockets.length) return
		const texts = messages.map((message) => encodeMessage(message))
		for (const socket of sockets) for (const text of texts) socket.send(text)
	}

	/** Sends this account the first letter and passes the others on (`send`). */
	async relay([mine, ...others]: readonly Letter[]): Promise<void> {
		// `send` raises nothing, so a later account's failure never has this one told again.
		await Promise.all([
			mine && this.receive(mine),
			others.length ? this.run(send(others)) : undefined,
		])
	}

	/**
	 * What a letter only names is read here: an account with no App open reads nothing, and one that
	 * arrives late still tells what is so now.
	 */
	private async receive({ to, messages = [], parts, listed }: Letter): Promise<void> {
		if (!this.online().length) return
		this.changes++
		if (!parts && !listed) return this.send(messages)
		const found = await this.latest(() =>
			this.run(
				Effect.all(
					{
						account: parts ? accountParts(to, parts) : Effect.undefined,
						summary: listed ? listedShare(to, listed.id) : Effect.undefined,
					},
					{ concurrency: 'unbounded' },
				),
			),
		)
		const news = [...messages]
		if (listed && found.summary !== undefined)
			news.push({
				_tag: 'SharedInstanceChanged',
				sharedInstanceId: listed.id,
				list: listed.list,
				summary: found.summary,
			})
		if (found.account) news.push({ _tag: 'AccountChanged', account: found.account })
		this.send(news)
	}

	/**
	 * A friend's presence changed: passes it on to this account, the first of `userIds`, and to the
	 * others, and answers with the presence of each. A friend who hides theirs only asks, with no
	 * message. An account whose sockets went without a close event is still listed, so it takes
	 * itself off.
	 */
	async friendPresence(
		[userId, ...others]: readonly string[],
		message: MainServerMessage | null,
	): Promise<UserStatus[]> {
		if (userId === undefined) return []
		if (message) this.send([message])
		const [statuses] = await Promise.all([
			tellPresence(this.env, others, message),
			this.online().length ? undefined : this.takeOffline(userId),
		])
		const own = this.status()
		return own ? [own, ...statuses] : statuses
	}

	async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
		const connection = attachment(socket)
		if (Date.parse(connection.expires) <= nowMillis()) return this.alarm()
		if (typeof raw !== 'string' || raw.length > 4096) {
			socket.close(1009, 'Invalid message')
			return
		}
		const message = decodeMessage(raw)
		if (Option.isNone(message)) {
			socket.close(1007, 'Invalid message')
			return
		}
		if (message.value._tag === 'Refresh') return this.refresh(socket, connection)
		const { profileName } = message.value
		if (profileName !== null && profileName.length > MAX_PROFILE) return
		if (profileName === connection.presence.profileName) return
		connection.presence = {
			userId: connection.userId,
			profileName,
			lastUpdate: iso(nowMillis()),
		}
		socket.serializeAttachment(connection)
		if (!connection.hidden) await this.broadcast(connection.userId)
	}

	/** Sends the App on `socket` the whole account, as it asked. */
	private async refresh(socket: WebSocket, connection: Connection): Promise<void> {
		const now = nowMillis()
		if (now - connection.refreshed < REFRESH_MS) return
		socket.serializeAttachment({ ...connection, refreshed: now })
		const account = await this.latest(() => this.run(wholeAccount(connection.userId)))
		if (socket.readyState === WebSocket.OPEN)
			socket.send(encodeMessage({ _tag: 'AccountChanged', account }))
	}

	async webSocketClose(socket: WebSocket): Promise<void> {
		socket.close()
		// Also after a session ended, which took the account offline at once unless that failed.
		if (this.online().length) return
		const { userId, hidden } = attachment(socket)
		await this.ctx.storage.put<Left>(LEFT, { userId, hidden })
		await this.ctx.storage.setAlarm(nowMillis() + AWAY_MS)
	}

	async webSocketError(socket: WebSocket): Promise<void> {
		await this.webSocketClose(socket)
	}

	/**
	 * Set for when an open socket is to move the end of its session, as a call would, or close as
	 * that was ended. Or for when the last App to leave has been away for long enough.
	 */
	async alarm(): Promise<void> {
		const soon = nowMillis() + MOVES_UNDER
		const due = this.ctx
			.getWebSockets()
			.filter(
				(socket) =>
					socket.readyState === WebSocket.OPEN && Date.parse(attachment(socket).expires) <= soon,
			)
		const expired: WebSocket[] = []
		if (due.length) {
			const kept = await this.run(keepSessions(due.map((socket) => attachment(socket).sessionId)))
			// Its last App may have left meanwhile, which the alarm is for as well.
			if (!kept) {
				const again = this.online().length ? KEEP_AGAIN_MS : AWAY_MS
				return this.ctx.storage.setAlarm(nowMillis() + again)
			}
			for (const socket of due) {
				const connection = attachment(socket)
				if (kept.ids.includes(connection.sessionId))
					socket.serializeAttachment({ ...connection, expires: kept.expires })
				else {
					expired.push(socket)
					socket.close(4001, 'Session expired')
				}
			}
		}
		if (!this.online().length) {
			const left = expired[0] ? attachment(expired[0]) : await this.ctx.storage.get<Left>(LEFT)
			if (left) await this.wentOffline(left)
		}
		await this.scheduleExpiry()
	}

	/** Closes the installations whose session was revoked, including idle hibernating sockets. */
	async revalidateSessions(): Promise<void> {
		// For a socket whose session is being read right now.
		this.changes++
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

	private async wentOffline({ userId, hidden }: Left): Promise<void> {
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
		gone: MainServerMessage | null = null,
	): Promise<UserStatus[]> {
		const friends = await this.run(onlineFriends(userId))
		const status = this.status()
		const message: MainServerMessage | null = status ? { _tag: 'StatusUpdate', status } : gone
		return tellPresence(this.env, friends, message)
	}

	private async scheduleExpiry(): Promise<void> {
		const expiries = this.online().map((socket) => Date.parse(attachment(socket).expires))
		if (expiries.length) await this.ctx.storage.setAlarm(Math.min(...expiries) - MOVES_UNDER)
	}
}

/** Whose last App left, kept for the alarm. */
type Left = Pick<Connection, 'userId' | 'hidden'>
const LEFT = 'left'

function attachment(socket: WebSocket): Connection {
	return socket.deserializeAttachment() as Connection
}

const setOnline = (userId: string) =>
	run`INSERT OR IGNORE INTO online_accounts (user_id) VALUES (${userId})`

export const onlineFriends = (userId: string) =>
	all<{
		id: string
	}>`SELECT o.user_id AS id FROM friends f JOIN online_accounts o ON o.user_id = CASE WHEN f.user_id = ${userId} THEN f.friend_id ELSE f.user_id END WHERE f.accepted = 1 AND (f.user_id = ${userId} OR f.friend_id = ${userId})`.pipe(
		Effect.map((rows) => rows.map((row) => row.id)),
	)

/** Messages for one account, and then what it now has in `parts` and of the share `listed`. */
export type Letter = {
	readonly to: string
	readonly messages?: readonly MainServerMessage[]
	readonly parts?: readonly AccountPart[]
	/** A share that the account's list may show differently now, and what of it changed. */
	readonly listed?: { readonly id: string; readonly list: ShareList }
}

/** The most accounts' objects one request calls. Each of them passes the rest on the same way. */
const BRANCHES = 10

/** `items` in at most `BRANCHES` groups, as even as they come. */
const branches = <A>(items: readonly A[]) =>
	Array.from({ length: Math.min(items.length, BRANCHES) }, (_, branch) =>
		items.filter((_, index) => index % BRANCHES === branch),
	)

/**
 * Delivers each letter, in a few hops however many there are. An object that a deploy just restarted
 * fails the first call to it, so each is tried twice.
 */
const deliver = (env: Env, letters: readonly Letter[]) =>
	Promise.all(
		branches(letters).map((group) => {
			const relay = () => env.ACCOUNT_HUB.getByName(group[0]!.to).relay(group)
			return relay().catch(relay)
		}),
	)

/**
 * `AccountHub.friendPresence` of every one of `userIds`, in a few hops however many there are. Those
 * that fail twice count as offline, so no friend's object keeps this account from connecting or
 * hides the ones it would have passed the message on to.
 */
const tellPresence = async (
	env: Env,
	userIds: readonly string[],
	message: MainServerMessage | null,
): Promise<UserStatus[]> =>
	(
		await Promise.all(
			branches(userIds).map((group) => {
				const ask = () => env.ACCOUNT_HUB.getByName(group[0]!).friendPresence(group, message)
				return ask()
					.catch(ask)
					.catch((error: unknown) => {
						Effect.runSync(Effect.logError('Could not reach a friend', error))
						return tellPresence(env, group.slice(1), message)
					})
			}),
		)
	).flat()

/**
 * Sends each letter to the online Apps of its account. A failure is logged, not raised: what is
 * stored stays right.
 */
export const send = (letters: readonly Letter[]) =>
	Effect.flatMap(Bindings, (env) => Effect.promise(() => deliver(env, letters))).pipe(
		Effect.asVoid,
		Effect.catchCause((cause) => Effect.logError('Live notification failed', Cause.squash(cause))),
	)

/** Sends the online Apps of `userId` what it now has in `parts`, after `messages`. */
export const accountChanged = (
	userId: string,
	parts: readonly AccountPart[],
	...messages: readonly MainServerMessage[]
) => send([{ to: userId, messages, parts }])

/** Hands the App's socket to its account's `AccountHub`. */
export const mainSocket = Effect.fn('live.socket.mainSocket')(function* (request: Request) {
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return new Response('WebSocket required', { status: 426 })
	const account = yield* accountFor(tokenOf(HttpHeaders.fromInput(request.headers)))
	const env = yield* Bindings
	return yield* Effect.promise(() => env.ACCOUNT_HUB.getByName(account.id).fetch(request))
})
