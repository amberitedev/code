import type { PlayerLists } from '@amberite/contracts/core'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { ChangePlayerAccess, PlayerAccess } from './PlayerAccess.ts'

const server = { coreId: 'core', serverId: 'survival' }
const lists: PlayerLists = {
	whitelistOn: true,
	allowed: [
		{ id: 'a', name: 'Alex', shared: true },
		{ id: 's', name: 'Steve', shared: false },
	],
	banned: [{ id: 's', name: 'Steve', reason: 'griefing' }],
}

const field = Locator.className('self-stretch')
const reason = field.pipe(Locator.inside(Locator.className('flex-2')))
const bans = field.pipe(Locator.inside(HtmlLocator.role('region', { name: 'Banned players' })))

const scene = (steps: (scene: HtmlScene.Steps<typeof PlayerAccess>) => void) =>
	Effect.map(HtmlScene.make(PlayerAccess, server), (s) =>
		steps(
			s
				.loaded('lists', lists)
				.expectMount(
					field.pipe(Locator.inside(HtmlLocator.role('region', { name: 'Whitelist' }))),
					FocusInputOnClick({}),
				)
				.expectMount(Locator.and(bans, Locator.not(reason)), FocusInputOnClick({}))
				.expectMount(reason, FocusInputOnClick({})),
		),
	)

it.effect('adds a player by name, and says when nobody has it', () =>
	scene((s) => {
		const name = HtmlLocator.role('textbox', { name: 'Minecraft name to add' })
		const change = { _tag: 'Allow', name: 'Nobody' } as const
		s.type(name, ' Nobody ')
			.submit(name)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, {
				_tag: 'Failed',
				change,
				message: 'Nobody in Minecraft is called Nobody.',
			})
			.expect(HtmlLocator.role('alert'))
			.toHaveText('Nobody in Minecraft is called Nobody.')
			.expect(name)
			.toHaveValue(' Nobody ')
	}),
)

it.effect('bans with a reason, then empties the form', () =>
	scene((s) => {
		const name = HtmlLocator.role('textbox', { name: 'Minecraft name to ban' })
		const change = { _tag: 'Ban', name: 'Steve', reason: 'lava' } as const
		s.type(name, 'Steve')
			.type(HtmlLocator.role('textbox', { name: 'Reason (optional)' }), 'lava')
			.submit(name)
			.expectExact(ChangePlayerAccess.make({ ...server, change }))
			.resolve(ChangePlayerAccess, { _tag: 'Changed', change })
			.expect(name)
			.toHaveValue('')
			.expect(Locator.text('griefing'))
			.toExist()
	}),
)
