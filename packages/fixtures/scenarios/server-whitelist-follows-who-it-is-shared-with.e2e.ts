import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { expect } from 'e2e'

import { rpc } from '../src/backend.ts'
import {
	friends,
	linkMinecraft,
	minecraftAccounts,
	onCore,
	server,
	stack,
	test,
	until,
} from './amberite.ts'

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
	/** The dropdown in a player's row that says what they are here. */
	const role = (name: string) =>
		screen.getByRole('combobox', { name: `Role of ${name}`, exact: true })
	const row = (name: string) => screen.getByRole('row').filter({ has: role(name) })
	const add = async (name: string, as: 'Whitelisted' | 'Banned') => {
		await screen.getByRole('button', { name: 'Add user' }).click()
		const popup = screen.getByRole('dialog', { name: 'Add user' })
		await popup.getByRole('textbox', { name: 'Minecraft username' }).fill(name)
		await popup.getByRole('button', { name: as }).click()
		await popup.getByRole('button', { name: 'Add user' }).click()
		await expect(role(name)).toHaveText(as)
		await expect(popup).toBeHidden()
	}
	const switchWhitelist = async () => {
		await screen.getByRole('button', { name: 'Server settings' }).click()
		const settings = screen.getByRole('dialog')
		await settings.getByRole('tab', { name: 'Properties' }).click()
		await settings.getByRole('switch', { name: 'Enable whitelist' }).click()
		await settings.getByRole('button', { name: 'Save', exact: true }).click()
		await expect(settings.getByRole('toolbar', { name: 'Unsaved changes' })).toBeHidden()
		await settings.getByRole('button', { name: 'Close' }).click()
		await expect(settings).toBeHidden()
	}

	await amberite.open(alice, `/hosting/manage/${survival.id}/access`)
	await expect(role(bob.account.name)).toHaveText('Whitelisted')
	await add('MHF_Steve', 'Whitelisted')
	await gameSays('Reloaded the whitelist')
	await add('MHF_Creeper', 'Banned')
	await gameSays('Banned MHF_Creeper')
	await app.screenshot('whitelist-and-bans')

	const beforeLink = log().length
	await linkMinecraft(bob, ['BobAlt'])
	// On the page that was already open.
	await expect(role('BobAlt')).toHaveText('Whitelisted')
	await gameSays('Reloaded the whitelist', beforeLink)
	await app.screenshot('linked-account-added')

	await onCore(survival.core, (rpc) =>
		rpc.SendCommand({ serverId: survival.id, command: 'op MHF_Steve' }),
	)
	await gameSays('Made MHF_Steve a server operator')
	await row('MHF_Creeper').getByRole('button', { name: 'Unban' }).click()
	await expect(role('MHF_Creeper')).toBeHidden()
	await gameSays('Unbanned MHF_Creeper')

	await role('MHF_Steve').click()
	await screen.getByRole('option', { name: 'Banned' }).click()
	await expect(role('MHF_Steve')).toHaveText('Banned')
	await gameSays('Banned MHF_Steve')
	await role('MHF_Steve').click()
	await screen.getByRole('option', { name: 'Whitelisted' }).click()
	await expect(role('MHF_Steve')).toHaveText('Whitelisted')
	await gameSays('Unbanned MHF_Steve')

	await switchWhitelist()
	await gameSays('Whitelist is now turned off')
	await row('MHF_Steve').getByRole('button', { name: 'Revoke access' }).click()
	const revoking = screen.getByRole('dialog', { name: 'Revoke access' })
	await app.screenshot('revoking-while-the-whitelist-is-off')
	await revoking.getByRole('button', { name: 'Revoke access' }).click()
	await expect(role('MHF_Steve')).toBeHidden()
	await gameSays('Made MHF_Steve no longer a server operator')
	await switchWhitelist()
	await gameSays('Whitelist is now turned on')

	const beforeUnshare = log().length
	await rpc(alice.account, 'RemovePlayers', {
		coreId: survival.core.id,
		serverId: survival.id,
		userIds: [bob.account.id],
	})
	await gameSays('Reloaded the whitelist', beforeUnshare)
	await expect(
		screen.getByRole('row').filter({ hasText: alice.account.name }).filter({ hasText: 'Owner' }),
	).toBeVisible()
	for (const name of [bob.account.name, 'BobAlt']) await expect(role(name)).toBeHidden()
})
