import type { PlayerLists } from '@amberite/contracts/core'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal, ConfirmModalEvents } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { assert, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { FocusSearch } from '../../sharing/components/AddFriendsRow.ts'
import { ChangePlayerAccess, PlayerAccess, playersOf } from './PlayerAccess.ts'

const server = { coreId: 'core', serverId: 'survival' }
const lists: PlayerLists = {
	whitelistOn: true,
	allowed: [
		{ id: 'z', name: 'Zuri', shared: false },
		{ id: 'aa-11', name: 'Sam', shared: true },
		{ id: 's', name: 'Steve', shared: false },
	],
	banned: [{ id: 's', name: 'Steve', reason: 'griefing' }],
	removed: [],
}

it('lists everyone once: the owner by any of their accounts, the removed in place, the banned last', () => {
	const removed = [
		{ id: 'm', name: 'Maya' },
		// Back on the list since.
		{ id: 'z', name: 'Zuri' },
		// Shared with, so the server lists them too.
		{ id: 'made-from-name', name: 'Kai' },
	]
	assert.deepStrictEqual(
		playersOf(
			{ ...lists, removed: [{ id: 'k', name: 'Kai' }] },
			[{ id: 'AA11', name: 'old name', main: true }],
			removed,
		).map(({ name, state }) => [name, state]),
		[
			['Sam', 'owner'],
			['Kai', 'removed'],
			['Maya', 'removed'],
			['Zuri', 'allowed'],
			['Steve', 'banned'],
		],
	)
})

const button = (name: string) => HtmlLocator.role('button', { name })

const field = (role: 'form' | 'search') =>
	Locator.inside(HtmlLocator.role(role), Locator.className('self-stretch'))

const scene = (steps: (scene: HtmlScene.Steps<typeof PlayerAccess>) => void) =>
	Effect.map(HtmlScene.make(PlayerAccess, { ...server, online: [] }), (s) =>
		steps(
			s
				.shared(I18n, englishIntl)
				.loaded('lists', lists)
				.keepPending('account')
				.expectMount(FocusSearch({}))
				.expectMount(field('form'), FocusInputOnClick({}))
				.expectMount(field('search'), FocusInputOnClick({})),
		),
	)

it.effect('removes at once, and Undo adds them again', () =>
	scene((s) => {
		const add = { _tag: 'Add', name: 'Zuri', id: 'z' } as const
		const remove = { _tag: 'Remove', player: { id: 'z', name: 'Zuri' } } as const
		s.click(button('Remove Zuri'))
			.expectExact(ChangePlayerAccess.make({ ...server, change: remove }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: remove })
			.loaded('lists', { ...lists, allowed: lists.allowed.filter(({ id }) => id !== 'z') })
			.click(button('Undo'))
			.expectExact(ChangePlayerAccess.make({ ...server, change: add }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: add })
	}),
)

it.effect('bans only once confirmed', () =>
	scene((s) => {
		const ban = { _tag: 'Ban', player: { id: 'z', name: 'Zuri' } } as const
		s.click(button('Ban Zuri'))
			.expectNone()
			.childEmit(ConfirmModal, 'confirm', ConfirmModalEvents.Proceed())
			.expectExact(ChangePlayerAccess.make({ ...server, change: ban }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: ban })
	}),
)

it.effect('keeps the typed name when nobody has it', () =>
	scene((s) => {
		const name = HtmlLocator.role('textbox', { name: 'Minecraft username' })
		const change = { _tag: 'Add', name: 'Nobody', id: null } as const
		const reason = 'Nobody in Minecraft is called Nobody.'
		s.click(button('Add'))
			.type(name, ' Nobody ')
			.submit(name)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Failed', change, reason })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { type: 'error', title: 'Player could not be added', text: reason },
				}),
			)
			.expect(name)
			.toHaveValue(' Nobody ')
	}),
)
