import { expect } from 'e2e'

import { linkMinecraft, minecraftAccounts, stack, test } from './amberite.ts'

test('someone changes their main Minecraft account, then signs in with another one', async ({
	amberite,
	app,
	screen,
}) => {
	const { alice } = await amberite.seed(async () => {
		const { alice } = await stack({ apps: ['alice'] })
		await minecraftAccounts(alice, [alice, 'AliceAlt', 'Alice_Builds'])
		await linkMinecraft(alice, ['AliceAlt'])
		return { alice }
	})
	const unlink = (name: string) => screen.getByRole('button', { name: `Unlink ${name}` })

	await amberite.open(alice, '/')
	await screen.getByRole('button', { name: 'Settings' }).click()
	await screen.getByRole('button', { name: 'Account', exact: true }).click()
	await expect(unlink(alice.account.name)).toBeDisabled()
	// An account that is only in the launcher may be someone else's.
	await expect(screen.getByText('Alice_Builds')).toBeHidden()
	await app.screenshot('account-settings')
	await screen.getByRole('button', { name: 'Make main' }).click()
	await unlink(alice.account.name).click()
	await expect(unlink(alice.account.name)).toBeHidden()
	await expect(unlink('AliceAlt')).toBeDisabled()
	await app.screenshot('main-changed-and-old-unlinked')

	await amberite.open(alice, '/')
	await screen.getByRole('button', { name: 'Amberite account' }).click()
	await screen.getByRole('menuitem', { name: 'Sign out' }).click()
	await screen.getByRole('button', { name: 'Sign in to Amberite' }).click()
	await screen.getByRole('menuitem', { name: 'Add account' }).click()
	await expect(screen.getByText('Sign in with', { exact: true })).toBeVisible()
	const saved = screen.getByRole('dialog').getByRole('button', { name: 'Alice_Builds' })
	// Waits for the window to stop moving in.
	await saved.hover()
	await app.screenshot('sign-in')
	await saved.click()
	await screen.getByRole('button', { name: 'Amberite account' }).waitFor()

	await screen.getByRole('button', { name: 'Settings' }).click()
	await screen.getByRole('button', { name: 'Account', exact: true }).click()
	await expect(unlink('Alice_Builds')).toBeDisabled()
	await screen.getByRole('button', { name: 'Delete account' }).click()
	const confirm = screen.getByRole('dialog', { name: 'Delete your Amberite account?' })
	await confirm.getByRole('textbox').fill('Alice_Builds')
	await confirm.getByRole('button', { name: 'Delete account' }).click()
	await expect(unlink('Alice_Builds')).toBeHidden()
	await app.screenshot('account-deleted')
})
