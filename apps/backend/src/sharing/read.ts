import { D1Client } from '@effect/sql-d1/D1Client'
import {
	Forbidden,
	type InstanceUser,
	type InstanceUsers,
	type InviteLink,
	NotFound,
	NotMember,
	type Share,
	type SharedInstanceSummary,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import { Statement } from 'effect/sql'

import { attach } from '../common/attachments'
import { type InstanceRow, PLAYERS, iconConfig, now } from './access'
import {
	EMPTY_ROOT,
	HOLDER_COLUMNS,
	type HolderRow,
	type VersionRow,
	manifestOf,
	reachable,
	versionDownload,
} from './pool'
import { type HostedServerRow, joinAddress } from './servers'

// A share as its people read it. One batch reads all of it, so every page that shows a share costs
// one call, and every row comes from an index on the share: the cost follows its own members.

export const userReads = (sql: D1Client, id: string) =>
	[
		sql<InstanceUser>`SELECT m.user_id AS id, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl, m.joined_at AS joinedAt, m.join_type AS joinType, m.last_played AS lastPlayed FROM shared_instance_users m JOIN users u ON u.id = m.user_id WHERE m.instance_id = ${id}`,
		// A server's links are listed with its players.
		sql<InviteLink>`SELECT id, expiration, max_uses AS maxUses, uses FROM shared_instance_invites WHERE instance_id = ${id} AND server_id IS NULL AND expiration > ${now()} ORDER BY expiration`,
	] as const

export const usersFrom = (
	users: readonly InstanceUser[],
	links: readonly InviteLink[],
	owner: boolean,
): InstanceUsers => ({
	users,
	tokens: links.filter((link) => link.maxUses === 0 || link.uses < link.maxUses).length,
	links: owner ? links : null,
})

/** Who the share is shared with, as its owner sees it. */
export const shareUsers = Effect.fn('sharing.read.shareUsers')(function* (id: string) {
	const sql = yield* D1Client
	const [users, links] = yield* Effect.orDie(sql.batch(userReads(sql, id)))
	return usersFrom(users, links, true)
})

/** What a batch of these statements answers. */
type Rows<Statements extends readonly Statement.Statement<object>[]> = {
	readonly [Index in keyof Statements]: Effect.Success<Statements[Index]>
}

const LATEST = `(SELECT v.version FROM shared_instance_versions v WHERE v.instance_id = i.id ORDER BY v.ready DESC, v.version DESC LIMIT 1)`

/** What `shareFrom` answers from, for a caller to read with whatever else it does. */
export const shareReads = (sql: D1Client, id: string, userId: string) => {
	const latestOf = Statement.literal(LATEST)
	return [
		sql<InstanceRow>`SELECT * FROM shared_instances WHERE id = ${id}`,
		sql<VersionRow>`SELECT v.* FROM shared_instances i JOIN shared_instance_versions v ON v.instance_id = i.id AND v.version = ${latestOf} WHERE i.id = ${id}`,
		sql<HolderRow>`SELECT ${sql.literal(HOLDER_COLUMNS)} FROM shared_instances i JOIN shared_instance_versions v ON v.instance_id = i.id AND v.version = ${latestOf} JOIN core_holdings h ON h.version_hash = v.version_hash AND h.core_id IN (i.home, i.replica) JOIN cores c ON c.id = h.core_id WHERE i.id = ${id}`,
		sql<{
			content: number
		}>`SELECT COUNT(*) AS content FROM shared_instances i JOIN shared_instance_reports r ON r.instance_id = i.id AND r.version = ${latestOf} AND r.kind = 'content' WHERE i.id = ${id}`,
		sql<
			HostedServerRow & { address: string; public_address: string | null; joined: number }
		>`SELECT s.*, c.address, c.public_address, p.joined_at IS NOT NULL AS joined FROM ${sql.literal(PLAYERS)} JOIN cores c ON c.id = s.core_id WHERE s.instance_id = ${id} AND p.user_id = ${userId} ORDER BY p.joined_at IS NULL, p.joined_at LIMIT 1`,
		...userReads(sql, id),
	] as const
}

/**
 * The share as `userId` sees it, and its latest version's manifest beside the answer unless the
 * caller has it (`have`). Someone with only a pending invite reads it too, with `joined` false.
 */
export const shareFrom = Effect.fn('sharing.read.shareFrom')(function* (
	[[item], [version], holders, [reports], [server], users, links]: Rows<
		ReturnType<typeof shareReads>
	>,
	userId: string,
	have?: number,
) {
	if (!item) return yield* NotFound.of('share')
	const owner = item.owner_id === userId
	const membership = users.find((user) => user.id === userId)
	if (!owner && !membership && !server)
		return yield* new NotMember({ message: 'Shared instance access was revoked' })
	const member = owner || !!membership?.joinedAt
	const latest = item.quarantine ? undefined : version
	if (latest && latest.version !== have) yield* attach(yield* manifestOf(latest))
	const files = latest && latest.version_hash !== EMPTY_ROOT && latest.ready === 1
	return {
		ownerId: item.owner_id,
		name: item.name,
		icon: item.icon,
		iconConfig: iconConfig(item),
		quarantine: item.quarantine === 1,
		installedOnce: item.installed_once === 1,
		joined: member || server?.joined === 1,
		// The App adds it to the instance's server list.
		linkedServer:
			server && !owner && !membership
				? { domain: joinAddress(server), region: '', onlineStatus: null }
				: null,
		users: member ? usersFrom(users, links, owner) : null,
		latest: latest
			? {
					version: latest.version,
					ready: latest.ready === 1,
					...(files
						? {
								download: yield* versionDownload(
									reachable([item.home, item.replica], holders),
									latest.version_hash,
								),
							}
						: {}),
					...(owner ? { reports: { content: reports?.content ?? 0 } } : {}),
				}
			: null,
	} satisfies Share
})

/** {@link shareFrom} of the share `id`. */
export const readShare = Effect.fn('sharing.read.readShare')(function* (
	id: string,
	userId: string,
	have?: number,
) {
	const sql = yield* D1Client
	return yield* shareFrom(yield* Effect.orDie(sql.batch(shareReads(sql, id, userId))), userId, have)
})

/** {@link readShare} for someone in the share: a pending invite does not count. */
export const joinedShare = Effect.fn('sharing.read.joinedShare')(function* (
	id: string,
	userId: string,
) {
	const share = yield* readShare(id, userId)
	if (!share.joined) return yield* new NotMember({ message: 'Shared instance access was revoked' })
	if (share.quarantine) return yield* Forbidden.of('quarantined')
	return share
})

export type SummaryRow = {
	id: string
	name: string
	icon: string | null
	icon_config: string | null
	owner_id: string
	core_id: string | null
	version: number
	game_version: string
	loader: SharedInstanceSummary['loader']
}

// The version columns copy the manifest's, so no share's manifest is read.
const SUMMARY = `SELECT i.id, i.name, i.icon, i.icon_config, i.owner_id, i.core_id, v.version, v.game_version, v.loader
	FROM shared_instances i JOIN shared_instance_versions v ON v.instance_id = i.id AND v.version =
		(SELECT MAX(version) FROM shared_instance_versions WHERE instance_id = i.id AND ready = 1)
	WHERE i.quarantine = 0 AND i.id`

export const summary = (row: SummaryRow): SharedInstanceSummary => ({
	id: row.id,
	name: row.name,
	icon: row.icon,
	iconConfig: iconConfig(row),
	ownerId: row.owner_id,
	version: row.version,
	gameVersion: row.game_version,
	loader: row.loader,
})

/**
 * Every share `userId` can install: their own, those they joined, and those of servers they play
 * on. None while sharing is closed to them.
 */
export const summaryRead = (sql: D1Client, userId: string) =>
	sql<SummaryRow>`${sql.literal(SUMMARY)} IN (SELECT instance_id FROM shared_instance_users WHERE user_id = ${userId} AND joined_at IS NOT NULL
		UNION SELECT s.instance_id FROM ${sql.literal(PLAYERS)} WHERE p.user_id = ${userId} AND p.joined_at IS NOT NULL)
		AND NOT EXISTS (SELECT 1 FROM sharing_blacklist WHERE user_id = ${userId})`

/** How the list of `userId` shows the share `id`: null when it does not. */
export const listedShare = Effect.fn('sharing.read.listedShare')(function* (
	userId: string,
	id: string,
) {
	const sql = yield* D1Client
	const [row] = yield* Effect.orDie(sql<SummaryRow>`${summaryRead(sql, userId)} AND i.id = ${id}`)
	return row ? summary(row) : null
})
