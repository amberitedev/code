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
import { ChangePlayerAccess, PlayerAccess, playersOf } from './PlayerAccess.ts'

const server = { coreId: 'core', serverId: 'survival' }
const allowed = (id: string, name: string, shared = false) => ({
	id,
	name,
	shared,
	operator: name === 'Zuri',
})
const lists: PlayerLists = {
	whitelistOn: true,
	allowed: [
		allowed('k', 'Kai', true),
		allowed('m', 'Maya'),
		allowed('z', 'Zuri'),
		allowed('aa-11', 'Sam', true),
		allowed('s', 'Steve'),
	],
	banned: [{ id: 's', name: 'Steve', reason: 'griefing' }],
}

it('lists everyone once: the owner by any of their accounts, then the operators', () => {
	assert.deepStrictEqual(
		playersOf(lists, [{ id: 'AA11', name: 'old name', main: true }], ['maya']).map(
			({ name, section, owner }) => [name, section, owner],
		),
		[
			['Sam', 'offline', true],
			['Zuri', 'offline', false],
			['Kai', 'offline', false],
			['Maya', 'online', false],
			['Steve', 'banned', false],
		],
	)
})

const button = (name: string) => HtmlLocator.role('button', { name })
const field = HtmlLocator.role('textbox', { name: 'Search or add a player...' })

const scene = (steps: (scene: HtmlScene.Steps<typeof PlayerAccess>) => void) =>
	Effect.map(HtmlScene.make(PlayerAccess, { ...server, online: [] }), (s) =>
		steps(
			s
				.shared(I18n, englishIntl)
				.loaded('lists', lists)
				.keepPending('account')
				.expectMount(
					Locator.inside(HtmlLocator.role('search'), Locator.className('self-stretch')),
					FocusInputOnClick({}),
				),
		),
	)

it.effect('removes only those sharing does not let in', () =>
	scene((s) => {
		const change = { _tag: 'Remove', player: { id: 'm', name: 'Maya' } } as const
		s.expect(button('Remove Kai'))
			.toBeAbsent()
			.click(button('Remove Maya'))
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change })
	}),
)

it.effect('makes an operator and takes it away again', () =>
	scene((s) => {
		const change = (id: string, name: string, on: boolean) =>
			({ _tag: 'SetOperator', player: { id, name }, on }) as const
		s.click(button('Maya is an operator'))
			.expectExact(ChangePlayerAccess.make({ ...server, change: change('m', 'Maya', true) }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: change('m', 'Maya', true) })
			.click(button('Zuri is an operator'))
			.expectExact(ChangePlayerAccess.make({ ...server, change: change('z', 'Zuri', false) }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change: change('z', 'Zuri', false) })
	}),
)

it.effect('bans only once confirmed', () =>
	scene((s) => {
		const change = { _tag: 'Ban', player: { id: 'z', name: 'Zuri' } } as const
		s.click(button('Ban Zuri'))
			.expectNone()
			.childEmit(ConfirmModal, 'confirm', ConfirmModalEvents.Proceed())
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change })
	}),
)

it.effect('adds who is searched for, and keeps the name when nobody has it', () =>
	scene((s) => {
		const change = { _tag: 'Add', name: 'Nobody' } as const
		const reason = 'Nobody in Minecraft is called Nobody.'
		s.type(field, 'zuri')
			.expect(button('Add'))
			.toBeDisabled()
			.type(field, ' Nobody ')
			.submit(field)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Failed', change, reason })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { type: 'error', title: 'Player could not be added', text: reason },
				}),
			)
			.expect(field)
			.toHaveValue(' Nobody ')
			.submit(field)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change })
			.expect(field)
			.toHaveValue('')
	}),
)
