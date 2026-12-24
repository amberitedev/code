import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { expect } from 'e2e'

import { rpc } from '../src/backend.ts'
import { friends, minecraftAccounts, onCore, server, stack, test, until } from './amberite.ts'

test("a running server's whitelist follows who it is shared with, and its owner bans players", async ({
	amberite,
	app,
	screen,
}) => {
	const { alice, bob, survival } = await amberite.seed(async () => {
		const { alice, bob, cores } = await stack({
			apps: ['alice', 'bob'],
			cores: [{ owner: 'alice' }],
		})
		await friends(alice, bob)
		await minecraftAccounts(bob, [bob, 'BobAlt'])
		await onCore(cores[0]!, (rpc) => rpc.AcceptEula())
		const survival = await server(cores[0]!, {
			name: 'Survival',
			loader: 'fabric',
			gameVersion: '1.21.1',
			players: [bob],
			running: true,
		})
		return { alice, bob, survival }
	})
	const logFile = NodePath.join(survival.core.dir, 'servers', survival.id, 'logs', 'latest.log')
	/** The game's log, empty until Java makes it. */
	const log = () => (NodeFS.existsSync(logFile) ? NodeFS.readFileSync(logFile, 'utf8') : '')
	/** Waits until the game says `text`, in its log past `since`. */
	const gameSays = (text: string, since = 0) =>
		until(`the game says "${text}"`, async () => log().includes(text, since))
	const access = `/hosting/manage/${survival.id}/access`

	await amberite.open(alice, access)
	const whitelist = screen.getByRole('region', { name: 'Whitelist' })
	const bans = screen.getByRole('region', { name: 'Banned players' })
	await expect(
		whitelist.getByRole('button', { name: `Remove ${bob.account.name} from the whitelist` }),
	).toBeVisible()
	await whitelist.getByRole('textbox').fill('MHF_Steve')
	await whitelist.getByRole('button', { name: 'Add player' }).click()
	await expect(
		whitelist.getByRole('button', { name: 'Remove MHF_Steve from the whitelist' }),
	).toBeVisible()
	await gameSays('Reloaded the whitelist')
	await bans.getByRole('textbox', { name: 'Minecraft name to ban' }).fill('MHF_Creeper')
	await bans.getByRole('textbox', { name: 'Reason (optional)' }).fill('Blew up the spawn')
	await bans.getByRole('button', { name: 'Ban player' }).click()
	await expect(bans.getByRole('button', { name: 'Unban MHF_Creeper' })).toBeVisible()
	await gameSays('Banned MHF_Creeper: Blew up the spawn')
	await app.screenshot('whitelist-and-bans')

	const beforeLink = log().length
	await amberite.open(bob, '/')
	await screen.getByRole('button', { name: 'Settings' }).click()
	await screen.getByRole('button', { name: 'Account', exact: true }).click()
	await screen.getByRole('button', { name: 'Link', exact: true }).click()
	await screen.getByRole('button', { name: 'Unlink BobAlt' }).waitFor()

	await amberite.open(alice, access)
	await expect(
		whitelist.getByRole('button', { name: 'Remove BobAlt from the whitelist' }),
	).toBeVisible()
	await gameSays('Reloaded the whitelist', beforeLink)
	await app.screenshot('linked-account-added')

	await onCore(survival.core, (rpc) =>
		rpc.SendCommand({ serverId: survival.id, command: 'op MHF_Steve' }),
	)
	await gameSays('Made MHF_Steve a server operator')
	await bans.getByRole('button', { name: 'Unban MHF_Creeper' }).click()
	await expect(bans.getByRole('button', { name: 'Unban MHF_Creeper' })).toBeHidden()
	await gameSays('Unbanned MHF_Creeper')
	await whitelist.getByRole('switch', { name: 'Whitelist' }).click()
	await expect(
		whitelist.getByText('Off. Anyone who finds this server can join, unless they are banned.'),
	).toBeVisible()
	await gameSays('Whitelist is now turned off')
	await whitelist.getByRole('button', { name: 'Remove MHF_Steve from the whitelist' }).click()
	await expect(
		whitelist.getByRole('button', { name: 'Remove MHF_Steve from the whitelist' }),
	).toBeHidden()
	await gameSays('Made MHF_Steve no longer a server operator')
	await app.screenshot('whitelist-off')
	await whitelist.getByRole('switch', { name: 'Whitelist' }).click()
	await gameSays('Whitelist is now turned on')

	const beforeUnshare = log().length
	await rpc(alice.account, 'RemovePlayers', {
		coreId: survival.core.id,
		serverId: survival.id,
		userIds: [bob.account.id],
	})
	await gameSays('Reloaded the whitelist', beforeUnshare)
	await amberite.open(alice, access)
	await expect(
		whitelist.getByRole('button', { name: `Remove ${alice.account.name} from the whitelist` }),
	).toBeVisible()
	for (const name of [bob.account.name, 'BobAlt'])
		await expect(
			whitelist.getByRole('button', { name: `Remove ${name} from the whitelist` }),
		).toBeHidden()
})
