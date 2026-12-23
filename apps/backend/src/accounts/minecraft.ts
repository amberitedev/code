// Minecraft accounts are how people sign in, and what they are called.
import { D1Client } from '@effect/sql-d1/D1Client'
import {
	Conflict,
	CurrentAccount,
	CurrentCore,
	LimitReached,
	type LinkedMinecraftAccount,
	MAX_MINECRAFT_ACCOUNTS,
	NotFound,
} from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import type { Headers } from 'effect/http'

import { accountLocked, newSessionFor } from '../common/auth'
import { randomId } from '../common/crypto'
import { all, Bindings, first } from '../common/services'
import { nowIso } from '../common/time'
import { accountsChanged } from '../cores/link'
import type { Handlers } from '../served'
import { checkProof, type ProvenAccount } from './proof'

/** A new account whose main Minecraft account is `proven`, as statements for the caller's batch. */
export const newUser = Effect.fn('accounts.minecraft.newUser')(function* (
	id: string,
	proven: ProvenAccount,
	isDev = false,
) {
	const sql = yield* D1Client
	return [
		sql`INSERT INTO users (id,username,main_minecraft,created,is_dev) VALUES (${id},${proven.name},${proven.id},${yield* nowIso},${Number(isDev)})`,
		sql`INSERT INTO minecraft_accounts (id,user_id,name,named) VALUES (${proven.id},${id},${proven.name},${proven.named})`,
	]
})

/** Drops the live connections of sessions that ended. */
export const revalidateSessions = (userId: string) =>
	Effect.flatMap(Bindings, (env) =>
		Effect.promise(() => env.FRIENDS.getByName(userId).revalidateSessions()),
	)

/** Copies the main account's name to `username`. Runs after anything that writes a name. */
const copyUsername = (userId: string) =>
	Effect.map(
		D1Client,
		(sql) =>
			sql`UPDATE users SET username = (SELECT name FROM minecraft_accounts WHERE id = main_minecraft) WHERE id = ${userId}`,
	)

const signIn = Effect.fn('accounts.minecraft.signIn')(function* (
	headers: Headers.Headers,
	proven: ProvenAccount,
) {
	const linked = yield* first<{
		userId: string
		locked: number
	}>`SELECT user_id AS userId, EXISTS(SELECT 1 FROM user_locks l WHERE l.user_id = a.user_id) AS locked FROM minecraft_accounts a WHERE id = ${proven.id}`
	if (linked?.locked) return yield* accountLocked()
	const userId = linked?.userId ?? (yield* randomId())
	const { session, insert } = yield* newSessionFor(headers, userId, proven.id)
	const sql = yield* D1Client
	yield* sql.batch([
		// An expired session may still be refreshable, so it stays until its refresh expires.
		sql`DELETE FROM sessions WHERE refresh_expires <= ${yield* nowIso}`,
		...(linked
			? [
					sql`UPDATE minecraft_accounts SET name = ${proven.name}, named = ${proven.named} WHERE id = ${proven.id} AND named <= ${proven.named}`,
					yield* copyUsername(userId),
				]
			: yield* newUser(userId, proven)),
		insert,
	])
	return { session, created: !linked }
})

export const minecraftHandlers = {
	SignInWithMinecraft: Effect.fn('accounts.SignInWithMinecraft')(function* (
		{ proof },
		{ headers },
	) {
		const proven = yield* checkProof(proof)
		return yield* signIn(headers, proven).pipe(
			// The Minecraft account was linked or unlinked since `signIn` looked it up.
			Effect.retry({ times: 1, while: (error) => error._tag === 'SqlError' }),
			Effect.catchTags({ SqlError: Effect.die }),
		)
	}),
	ListMinecraftAccounts: Effect.fn('accounts.ListMinecraftAccounts')(function* () {
		const user = yield* CurrentAccount
		const accounts = yield* all<{
			id: string
			name: string
		}>`SELECT id,name FROM minecraft_accounts WHERE user_id = ${user.id} ORDER BY id != ${user.main_minecraft}, name`
		return accounts.map((account): LinkedMinecraftAccount => ({
			...account,
			main: account.id === user.main_minecraft,
		}))
	}),
	LinkMinecraftAccounts: Effect.fn('accounts.LinkMinecraftAccounts')(function* ({ proofs }) {
		const user = yield* CurrentAccount
		const proven = yield* Effect.forEach(proofs, checkProof)
		if (!proven.length) return { taken: [] }
		const mine = yield* all<{
			id: string
		}>`SELECT id FROM minecraft_accounts WHERE user_id = ${user.id}`
		const after = new Set([...mine, ...proven].map(({ id }) => id))
		if (after.size > MAX_MINECRAFT_ACCOUNTS)
			return yield* LimitReached.minecraftAccounts(MAX_MINECRAFT_ACCOUNTS)
		const sql = yield* D1Client
		const answers = yield* Effect.orDie(
			sql.batch([
				// One linked to someone else is left as it is and answers no row.
				...proven.map(
					({ id, name, named }) =>
						sql`INSERT INTO minecraft_accounts (id,user_id,name,named) VALUES (${id},${user.id},${name},${named}) ON CONFLICT(id) DO UPDATE SET name = excluded.name, named = excluded.named WHERE user_id = excluded.user_id RETURNING id`,
				),
				yield* copyUsername(user.id),
			]),
		)
		yield* accountsChanged(user.id)
		return { taken: proven.filter((_, index) => !answers[index]?.length).map(({ id }) => id) }
	}),
	UnlinkMinecraftAccount: Effect.fn('accounts.UnlinkMinecraftAccount')(function* ({ id }) {
		const user = yield* CurrentAccount
		const sql = yield* D1Client
		// Whoever signed in with it loses their session, except the one unlinking it.
		const [, unlinked] = yield* Effect.orDie(
			sql.batch([
				sql`UPDATE sessions SET minecraft_id = ${user.main_minecraft} WHERE id = ${user.session_id} AND minecraft_id = ${id}`,
				sql`DELETE FROM minecraft_accounts WHERE id = ${id} AND user_id = ${user.id} AND id != (SELECT main_minecraft FROM users WHERE id = ${user.id}) RETURNING 1`,
			]),
		)
		if (unlinked.length) {
			yield* revalidateSessions(user.id)
			yield* accountsChanged(user.id)
			return
		}
		const isMain =
			yield* first`SELECT 1 FROM users WHERE id = ${user.id} AND main_minecraft = ${id}`
		return yield* isMain ? Conflict.of('mainMinecraftAccount') : NotFound.of('minecraftAccount')
	}),
	SetMainMinecraftAccount: Effect.fn('accounts.SetMainMinecraftAccount')(function* ({ id }) {
		const user = yield* CurrentAccount
		const changed =
			yield* first`UPDATE users SET main_minecraft = a.id, username = a.name FROM minecraft_accounts a WHERE users.id = ${user.id} AND a.id = ${id} AND a.user_id = users.id RETURNING 1`
		if (!changed) return yield* NotFound.of('minecraftAccount')
	}),
	ListPlayerAccounts: Effect.fn('accounts.ListPlayerAccounts')(function* () {
		const core = yield* CurrentCore
		// The owner's rows have no server.
		const rows = yield* all<{
			serverId: string | null
			userId: string
			id: string
			name: string
		}>`SELECT p.serverId, p.userId, a.id, a.name FROM (SELECT NULL AS serverId, owner_id AS userId FROM cores WHERE id = ${core.id} UNION ALL SELECT server_id, user_id FROM hosted_server_players WHERE core_id = ${core.id}) p JOIN minecraft_accounts a ON a.user_id = p.userId ORDER BY p.serverId, p.userId, a.name`
		const owner: { id: string; name: string }[] = []
		const players: { serverId: string; userId: string; accounts: typeof owner }[] = []
		for (const { serverId, userId, id, name } of rows) {
			if (serverId === null) {
				owner.push({ id, name })
				continue
			}
			const last = players.at(-1)
			if (last?.serverId === serverId && last.userId === userId) last.accounts.push({ id, name })
			else players.push({ serverId, userId, accounts: [{ id, name }] })
		}
		return { owner, players }
	}),
} satisfies Handlers
