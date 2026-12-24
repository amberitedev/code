import { expect } from 'e2e'

import { minecraftAccounts, sql, stack, test } from './amberite.ts'

test('a first sign-in with Minecraft makes the account and links the ones ticked', async ({
	amberite,
	app,
	screen,
}) => {
	const { alice } = await amberite.seed(async () => {
		const { alice, bob } = await stack({ apps: ['alice'], users: ['bob'] })
		await minecraftAccounts(alice, ['Alice_Builds', 'AliceAlt', bob])
		return { alice }
	})
	const [theirs] = await sql(
		alice,
		'SELECT username FROM minecraft_users WHERE username NOT IN (?, ?)',
		['Alice_Builds', 'AliceAlt'],
	)
	const taken = String(theirs!.username)

	await amberite.open(alice, '/')
	await screen.getByRole('button', { name: 'Amberite account' }).click()
	await screen.getByRole('menuitem', { name: 'Sign out' }).click()
	await screen.getByRole('button', { name: 'Sign in to Amberite' }).click()
	await screen.getByRole('menuitem', { name: 'Add account' }).click()
	await screen.getByText('Sign in with', { exact: true }).waitFor()
	await app.screenshot('sign-in')
	await screen.getByRole('dialog').getByRole('button', { name: 'Alice_Builds' }).click()

	await screen.getByText('Are any of these also yours?').waitFor()
	await screen.getByRole('checkbox', { name: 'AliceAlt' }).click()
	await screen.getByRole('checkbox', { name: taken }).click()
	await app.screenshot('also-yours')
	await screen.getByRole('button', { name: 'Link 2 accounts' }).click()
	await expect(
		screen.getByText(`${taken}: It already belongs to another Amberite account.`),
	).toBeVisible()
	await app.screenshot('one-was-taken')

	await screen.getByRole('button', { name: 'Settings' }).click()
	await screen.getByRole('button', { name: 'Account', exact: true }).click()
	await expect(screen.getByRole('button', { name: 'Unlink Alice_Builds' })).toBeDisabled()
	await app.screenshot('account-settings')
	await screen.getByRole('button', { name: 'Make main' }).click()
	await screen.getByRole('button', { name: 'Unlink Alice_Builds' }).click()
	await expect(screen.getByRole('button', { name: 'Unlink Alice_Builds' })).toBeHidden()
	await expect(screen.getByRole('button', { name: 'Unlink AliceAlt' })).toBeDisabled()
	await app.screenshot('main-changed-and-old-unlinked')

	await screen.getByRole('button', { name: 'Delete account' }).click()
	const confirm = screen.getByRole('dialog', { name: 'Delete your Amberite account?' })
	await confirm.getByRole('textbox').fill('AliceAlt')
	await confirm.getByRole('button', { name: 'Delete account' }).click()
	await expect(screen.getByRole('button', { name: 'Unlink AliceAlt' })).toBeHidden()
	await app.screenshot('account-deleted')
})
