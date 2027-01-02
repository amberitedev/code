import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { fakeMojang, minecraftId } from '../../../apps/backend/tests/mojang.mjs'
import { rpc } from '../src/backend.ts'
import { type Account, type App, current, runtime } from '../src/context.ts'
import { sql } from '../src/rows.ts'

/**
 * Adds Minecraft accounts to an App's launcher, made up but good for signing in to Amberite: the
 * dev stack stands in for Mojang. An account of the stack stands for its main Minecraft account.
 * The first one is active. One the App has already, as the developer's own, stays as it is. The App encrypts the tokens it saves; only a debug build also reads
 * plain ones, when they start with `dev:`.
 */
export async function minecraftAccounts(
	app: App,
	accounts: ReadonlyArray<string | Account | App>,
): Promise<void> {
	for (const [index, account] of accounts.entries()) {
		const { id, name } =
			typeof account === 'string'
				? { id: minecraftId(account), name: account }
				: (await rpc(account, 'GetAccount', undefined)).minecraftAccounts[0]!
		await sql(
			app,
			`INSERT OR IGNORE INTO minecraft_users (uuid, active, username, access_token, refresh_token, expires)
			VALUES (?, ?, ?, ?, 'dev:refresh-token', ?)`,
			[id, index === 0 ? 1 : 0, name, `dev:${id}:${name}`, Date.UTC(2100, 0) / 1000],
		)
	}
}

/**
 * Links made-up Minecraft accounts to an Amberite account. The App only links one after a real
 * Microsoft sign-in, so this proves them to the backend itself, as the stack's Mojang.
 */
export async function linkMinecraft(
	account: Account | App,
	names: ReadonlyArray<string>,
): Promise<void> {
	const key = NodePath.join(current().data, 'backend', 'mojang-key.pem')
	const mojang = fakeMojang(NodeFS.readFileSync(key, 'utf8'))
	const { origin } = new URL(runtime().urls.backend)
	await rpc(account, 'LinkMinecraftAccounts', {
		proofs: names.map((name) => mojang.prove({ id: minecraftId(name), name }, { origin })),
	})
}
