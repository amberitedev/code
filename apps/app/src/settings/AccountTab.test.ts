import { knownAccount } from '@amberite/client-runtime/queries/account.testing'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { LinkMinecraftAccounts } from '../account/sign-in.ts'
import { englishIntl } from '../i18n.ts'
import { AccountTabNoDeps, SetMainMinecraftAccount, UnlinkMinecraftAccount } from './AccountTab.ts'

const main = '00000000-0000-4000-8000-000000000001'
const alt = '00000000-0000-4000-8000-000000000002'
const other = '00000000-0000-4000-8000-000000000003'

const tab = Effect.map(HtmlScene.make(AccountTabNoDeps, { userId: 'me' }), (scene) =>
	scene
		.shared(I18n, englishIntl)
		.loaded('account', {
			...knownAccount('me'),
			minecraftAccounts: [
				{ id: main, name: 'Steve', main: true },
				{ id: alt, name: 'Alex', main: false },
			],
		})
		.loaded('launcher', [
			{ id: main, name: 'Steve', active: true },
			{ id: other, name: 'Notch', active: false },
		]),
)

it.effect('unlinks any account but the main one', () =>
	Effect.map(tab, (scene) =>
		scene
			.expect(HtmlLocator.role('button', { name: 'Unlink Steve' }))
			.toBeDisabled()
			.click(HtmlLocator.role('button', { name: 'Unlink Alex' }))
			.expectExact(UnlinkMinecraftAccount.make({ id: alt }))
			.resolve(UnlinkMinecraftAccount, { _tag: 'Done' }),
	),
)

it.effect('makes another account the main one', () =>
	Effect.map(tab, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Make main' }))
			.expectExact(SetMainMinecraftAccount.make({ id: alt }))
			.resolve(SetMainMinecraftAccount, { _tag: 'Done' }),
	),
)

it.effect('links a launcher account that is not linked yet', () =>
	Effect.map(tab, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Link' }))
			.expectExact(LinkMinecraftAccounts.make({ ids: [other] }))
			.resolve(LinkMinecraftAccounts, []),
	),
)
