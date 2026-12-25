import type { PlayerLists } from '@amberite/contracts/core'
import { OwnedSelect } from '@amberite/ui/components/base/Combobox'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { assert, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { ChangePlayerAccess, membersOf, PlayerAccess } from './PlayerAccess.ts'

const server = { coreId: 'core', serverId: 'survival' }
const lists: PlayerLists = {
	whitelistOn: true,
	allowed: [
		{ id: 'aa-11', name: 'Alex', shared: true },
		{ id: 's', name: 'Steve', shared: false },
	],
	banned: [
		{ id: 's', name: 'Steve', reason: 'griefing' },
		{ id: 'g', name: 'Griefer', reason: null },
	],
}

it('lists everyone once, the owner by any of their accounts', () => {
	const members = membersOf(lists, [{ id: 'AA11', name: 'old name', main: true }])
	assert.deepStrictEqual(
		members.map(({ username, role }) => [username, role]),
		[
			['Alex', 'owner'],
			['Steve', 'banned'],
			['Griefer', 'banned'],
		],
	)
})

const scene = (steps: (scene: HtmlScene.Steps<typeof PlayerAccess>) => void) =>
	Effect.map(HtmlScene.make(PlayerAccess, server), (s) =>
		steps(
			s
				.shared(I18n, englishIntl)
				.loaded('lists', lists)
				.expectMount(HtmlLocator.placeholder('Search 3 users...'), FocusInputOnClick({})),
		),
	)

it.effect('lifts a ban, and first puts on the whitelist who is not on it', () =>
	scene((s) => {
		const unban = { _tag: 'Unban', id: 's' } as const
		s.childEmit(OwnedSelect, 'table-role-s', { _tag: 'Selected', value: 'whitelisted' })
			.expectExact(ChangePlayerAccess.make({ ...server, change: unban }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: unban })
			.childEmit(OwnedSelect, 'table-role-g', { _tag: 'Selected', value: 'whitelisted' })
			.expectExact(
				ChangePlayerAccess.make({
					...server,
					change: { _tag: 'Admit', id: 'g', name: 'Griefer' },
				}),
			)
	}),
)

it.effect('keeps the popup open when nobody has the name', () =>
	scene((s) => {
		const name = HtmlLocator.role('textbox', { name: 'Minecraft username' })
		const change = { _tag: 'Add', name: 'Nobody', role: 'whitelisted' } as const
		const reason = 'Nobody in Minecraft is called Nobody.'
		s.click(HtmlLocator.role('button', { name: 'Add user' }))
			.type(name, ' Nobody ')
			.submit(name)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Failed', change, reason })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { type: 'error', title: 'User could not be added', text: reason },
				}),
			)
			.expect(name)
			.toHaveValue(' Nobody ')
	}),
)
