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
	const players = screen.getByRole('table', { name: 'Players' })
	const section = (name: 'Offline' | 'Banned') => players.getByRole('rowgroup', { name })
	const row = (name: string) =>
		players.getByRole('row').filter({ has: screen.getByText(name, { exact: true }) })
	const inSection = (name: string, where: 'Offline' | 'Banned') =>
		expect(section(where).getByText(name, { exact: true })).toBeVisible()
	const add = async (name: string) => {
		await screen.getByRole('textbox', { name: 'Search or add a player...' }).fill(name)
		await screen.getByRole('main').getByRole('button', { name: 'Add', exact: true }).click()
		await inSection(name, 'Offline')
	}
	/** Presses a button in a player's row, which shows once it is pointed at. */
	const press = async (player: string, name: string) => {
		await row(player).hover()
		await row(player).getByRole('button', { name }).click()
	}
	/** Presses Ban or Unban in a player's row, and again in the popup that asks. */
	const confirm = async (action: 'Ban' | 'Unban', name: string) => {
		await press(name, `${action} ${name}`)
		const popup = screen.getByRole('dialog', { name: `${action} ${name}` })
		await app.screenshot(`asks-to-${action.toLowerCase()}`)
		await popup.getByRole('button', { name: action, exact: true }).click()
		await expect(popup).toBeHidden()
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
	await inSection(bob.account.name, 'Offline')
	// Sharing lets them in, so only a ban keeps them out.
	const canBe = (action: 'Ban' | 'Remove', name: string) =>
		row(name).getByRole('button', { name: `${action} ${name}` })
	await expect(canBe('Ban', bob.account.name)).toBeAttached()
	await expect(canBe('Remove', bob.account.name)).toHaveCount(0)
	await add('MHF_Steve')
	await gameSays('Reloaded the whitelist')
	await expect(canBe('Remove', 'MHF_Steve')).toBeAttached()
	await add('MHF_Creeper')
	await app.screenshot('adding-players')
	await confirm('Ban', 'MHF_Creeper')
	await gameSays('Banned MHF_Creeper')
	await section('Banned').getByRole('button', { name: 'Expand group' }).click()
	await inSection('MHF_Creeper', 'Banned')
	await app.screenshot('whitelist-and-bans')

	const beforeLink = log().length
	await linkMinecraft(bob, ['BobAlt'])
	// On the page that was already open.
	await expect(row('BobAlt')).toBeVisible()
	await gameSays('Reloaded the whitelist', beforeLink)
	await app.screenshot('linked-account-added')

	const operator = row('MHF_Steve').getByRole('button', { name: 'MHF_Steve is an operator' })
	await press('MHF_Steve', 'MHF_Steve is an operator')
	await gameSays('Made MHF_Steve a server operator')
	await expect(operator).toHaveAttribute('aria-pressed', 'true')
	await app.screenshot('operator')
	await operator.click()
	await gameSays('Made MHF_Steve no longer a server operator')
	await expect(operator).toHaveAttribute('aria-pressed', 'false')
	const beforeOperator = log().length
	await operator.click()
	await gameSays('Made MHF_Steve a server operator', beforeOperator)
	await confirm('Unban', 'MHF_Creeper')
	await inSection('MHF_Creeper', 'Offline')
	await gameSays('Unbanned MHF_Creeper')

	const beforeRemove = log().length
	await press('MHF_Creeper', 'Remove MHF_Creeper')
	await expect(row('MHF_Creeper')).toBeHidden()
	await gameSays('Reloaded the whitelist', beforeRemove)
	await app.screenshot('removed')

	await switchWhitelist()
	await gameSays('Whitelist is now turned off')
	const beforeOff = log().length
	await press('MHF_Steve', 'Remove MHF_Steve')
	await expect(row('MHF_Steve')).toBeHidden()
	await gameSays('Made MHF_Steve no longer a server operator', beforeOff)
	await switchWhitelist()
	await gameSays('Whitelist is now turned on')

	const beforeUnshare = log().length
	await rpc(alice.account, 'RemovePlayers', {
		coreId: survival.core.id,
		serverId: survival.id,
		userIds: [bob.account.id],
	})
	await gameSays('Reloaded the whitelist', beforeUnshare)
	await expect(row(alice.account.name).getByRole('img', { name: 'Owner' })).toBeVisible()
	for (const name of [bob.account.name, 'BobAlt']) await expect(row(name)).toBeHidden()
})
