import { D1Client } from '@effect/sql-d1/D1Client'
import type { Account, Friendship, SearchUser } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import type { Statement } from 'effect/sql'

import { publicUser } from '../common/auth'
import { type NotificationRow, notificationResponse } from '../common/notifications'
import type { UserRow } from '../common/types'
import { type ListedRow, publicCore } from '../cores'
import { type SummaryRow, summary, summaryRead } from '../sharing/read'
import { chosenPreferences } from '../social/preferences'

// Everything an App shows of its account, read in one batch. The main socket sends it on
// connecting and then only the parts that change, so an App never asks for any of it again.

/** Unread notifications an account is sent. */
const MAX_NOTIFICATIONS = 100

type FriendshipRow = {
	id: string
	username: string
	displayName: string | null
	avatarUrl: string | null
	accepted: number
	sent: number
	created: string
}

/** One part: the query it takes, and the part its rows make. */
const part = <Row extends object, A>(
	read: (sql: D1Client, userId: string) => Statement.Statement<Row>,
	from: (rows: readonly Row[]) => A,
) => ({ read, from: from as (rows: readonly object[]) => A })

const accountRow = (sql: D1Client, id: string) => sql<UserRow>`SELECT * FROM users WHERE id = ${id}`

// The account asking exists, so `users` has its row.
const PARTS: {
	[Part in keyof Account]: ReturnType<typeof part<object, Account[Part]>>
} = {
	user: part(accountRow, (rows) => publicUser(rows[0]!, true)),
	minecraftAccounts: part(
		(sql, id) =>
			sql<{
				id: string
				name: string
				main: number
			}>`SELECT a.id, a.name, a.id = u.main_minecraft AS main FROM minecraft_accounts a JOIN users u ON u.id = a.user_id WHERE a.user_id = ${id} ORDER BY main DESC, a.name`,
		(rows) => rows.map((account) => ({ ...account, main: account.main === 1 })),
	),
	preferences: part(accountRow, (rows) => chosenPreferences(rows[0]!)),
	friends: part(
		(sql, id) =>
			sql<FriendshipRow>`SELECT u.id, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl, f.accepted, f.user_id = ${id} AS sent, f.created FROM friends f JOIN users u ON u.id = CASE WHEN f.user_id = ${id} THEN f.friend_id ELSE f.user_id END WHERE f.user_id = ${id} OR f.friend_id = ${id} ORDER BY f.created`,
		(rows) =>
			rows.map(({ id, username, displayName, avatarUrl, accepted, sent, created }): Friendship => ({
				user: { id, username, displayName, avatarUrl },
				accepted: accepted === 1,
				sent: sent === 1,
				created,
			})),
	),
	blocked: part(
		(sql, id) =>
			sql<SearchUser>`SELECT u.id, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ${id}`,
		(rows) => rows,
	),
	notifications: part(
		(sql, id) =>
			sql<NotificationRow>`SELECT * FROM notifications WHERE user_id = ${id} AND read = 0 ORDER BY created DESC LIMIT ${MAX_NOTIFICATIONS}`,
		(rows) => rows.map(notificationResponse),
	),
	cores: part(
		(sql, id) => sql<ListedRow>`SELECT * FROM cores WHERE owner_id = ${id} ORDER BY created`,
		(rows) => rows.map(publicCore),
	),
	shares: part(
		(sql, id) => summaryRead(sql, id),
		(rows: readonly SummaryRow[]) => rows.map(summary),
	),
}

export type AccountPart = keyof Account

/** Parts of the account `userId`. */
export const accountParts = Effect.fn('live.account.accountParts')(function* <
	Part extends AccountPart,
>(userId: string, parts: readonly Part[]) {
	const sql = yield* D1Client
	const rows = yield* Effect.orDie(sql.batch(parts.map((name) => PARTS[name].read(sql, userId))))
	return Object.fromEntries(
		parts.map((name, index) => [name, PARTS[name].from(rows[index] ?? [])]),
	) as Pick<Account, Part>
})

export const wholeAccount = (userId: string) =>
	accountParts(userId, Object.keys(PARTS) as AccountPart[])
