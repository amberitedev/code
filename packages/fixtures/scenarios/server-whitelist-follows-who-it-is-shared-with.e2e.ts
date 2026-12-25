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
	const row = (name: string) =>
		screen.getByRole('listitem').filter({ has: screen.getByText(name, { exact: true }) })
	const add = async (name: string) => {
		await screen.getByRole('textbox', { name: 'Minecraft username' }).fill(name)
		await screen.getByRole('button', { name: 'Add player' }).click()
		await expect(row(name)).toContainText('Offline')
	}
	/** Presses Ban or Unban in a player's row, and again in the popup that asks. */
	const confirm = async (action: 'Ban' | 'Unban', name: string) => {
		await row(name).hover()
		await row(name)
			.getByRole('button', { name: new RegExp(`^${action}`) })
			.click()
		const popup = screen.getByRole('dialog', { name: `${action} ${name}` })
		await app.screenshot(`asks-to-${action.toLowerCase()}`)
		await popup.getByRole('button', { name: action, exact: true }).click()
		await expect(popup).toBeHidden()
		await expect(row(name)).toContainText(action === 'Ban' ? 'Banned' : 'Offline')
	}
	const switchWhitelist = async () => {
		await screen.getByRole('button', { name: 'Server settings' }).click()
		// A notification is a dialog too.
		const settings = screen
			.getByRole('dialog')
			.filter({ has: screen.getByRole('button', { name: 'Properties' }) })
		await settings.getByRole('button', { name: 'Properties' }).click()
		await settings.getByRole('switch', { name: 'Enable whitelist' }).click()
		await settings.getByRole('button', { name: 'Save', exact: true }).click()
		await expect(settings.getByRole('toolbar', { name: 'Unsaved changes' })).toBeHidden()
		await settings.getByRole('button', { name: 'Close' }).click()
		await expect(settings).toBeHidden()
	}

	await amberite.open(alice, `/hosting/manage/${survival.id}/access`)
	await expect(row(bob.account.name)).toBeVisible()
	await screen.getByRole('main').getByRole('button', { name: 'Add', exact: true }).click()
	await add('MHF_Steve')
	await gameSays('Reloaded the whitelist')
	await add('MHF_Creeper')
	await app.screenshot('adding-players')
	await confirm('Ban', 'MHF_Creeper')
	await gameSays('Banned MHF_Creeper')
	await app.screenshot('whitelist-and-bans')

	const beforeLink = log().length
	await linkMinecraft(bob, ['BobAlt'])
	// On the page that was already open.
	await expect(row('BobAlt')).toBeVisible()
	await gameSays('Reloaded the whitelist', beforeLink)
	await app.screenshot('linked-account-added')

	// Someone it is shared with can be let back in later too.
	await row('BobAlt').getByRole('button', { name: 'Remove BobAlt' }).click()
	await expect(row('BobAlt')).toContainText('Removed')
	await amberite.open(alice, `/hosting/manage/${survival.id}`)
	await amberite.open(alice, `/hosting/manage/${survival.id}/access`)
	await row('BobAlt').getByRole('button', { name: 'Undo' }).click()
	await expect(row('BobAlt')).toContainText('Offline')

	await onCore(survival.core, (rpc) =>
		rpc.SendCommand({ serverId: survival.id, command: 'op MHF_Steve' }),
	)
	await gameSays('Made MHF_Steve a server operator')
	await confirm('Unban', 'MHF_Creeper')
	await gameSays('Unbanned MHF_Creeper')

	const beforeRemove = log().length
	await row('MHF_Creeper').getByRole('button', { name: 'Remove MHF_Creeper' }).click()
	await expect(row('MHF_Creeper')).toContainText('Removed')
	await gameSays('Reloaded the whitelist', beforeRemove)
	await app.screenshot('removed-with-undo')
	const beforeUndo = log().length
	await row('MHF_Creeper').getByRole('button', { name: 'Undo' }).click()
	await expect(row('MHF_Creeper')).toContainText('Offline')
	await gameSays('Reloaded the whitelist', beforeUndo)

	await switchWhitelist()
	await gameSays('Whitelist is now turned off')
	await row('MHF_Steve').getByRole('button', { name: 'Remove MHF_Steve' }).click()
	await expect(row('MHF_Steve')).toContainText('can still join while the whitelist is off')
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
	await expect(row(alice.account.name)).toContainText('Owner')
	for (const name of [bob.account.name, 'BobAlt']) await expect(row(name)).toBeHidden()
})
