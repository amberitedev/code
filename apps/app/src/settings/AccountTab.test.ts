import { knownAccount } from '@amberite/client-runtime/queries/account.testing'
import { MinecraftAccountTaken } from '@amberite/contracts/accounts'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Menu, MenuEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { linkFailedNotification } from '../account/sign-in-failure.ts'
import { LinkMinecraftAccount } from '../account/sign-in.ts'
import { englishIntl } from '../i18n.ts'
import { AccountTabNoDeps, SetMainMinecraftAccount, UnlinkMinecraftAccount } from './AccountTab.ts'

const main = '00000000-0000-4000-8000-000000000001'
const alt = '00000000-0000-4000-8000-000000000002'

const tab = Effect.map(HtmlScene.make(AccountTabNoDeps, { userId: 'me' }), (scene) =>
	scene.shared(I18n, englishIntl).loaded('account', {
		...knownAccount('me'),
		minecraftAccounts: [
			{ id: main, name: 'Steve', main: true },
			{ id: alt, name: 'Alex', main: false },
		],
	}),
)

const picked = (value: string) => MenuEvents.Picked({ value })
const alexMenu = `menu-${alt}`

it.effect('unlinks any account but the main one', () =>
	Effect.map(tab, (scene) =>
		scene
			.expect(HtmlLocator.role('button', { name: 'Options for Steve' }))
			.toBeAbsent()
			.childEmit(Menu, alexMenu, picked('unlink'))
			.expectExact(UnlinkMinecraftAccount.make({ id: alt }))
			.resolve(UnlinkMinecraftAccount, { _tag: 'Done' }),
	),
)

it.effect('makes another account the main one', () =>
	Effect.map(tab, (scene) =>
		scene
			.childEmit(Menu, alexMenu, picked('make-main'))
			.expectExact(SetMainMinecraftAccount.make({ id: alt }))
			.resolve(SetMainMinecraftAccount, { _tag: 'Done' }),
	),
)

const taken = new MinecraftAccountTaken({ username: 'Notch' })

it.effect("links with Microsoft's window, and says when the account is someone else's", () =>
	Effect.map(tab, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Add account' }))
			.expectExact(LinkMinecraftAccount)
			.fail(LinkMinecraftAccount, taken)
			.sent(
				Notifications,
				NotificationChange.Added({ notification: linkFailedNotification(englishIntl, taken) }),
			),
	),
)
