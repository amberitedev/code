import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { PlayInstance } from '../commands.ts'
import { instance } from '../testInstance.ts'
import { JumpBackInNoDeps } from './JumpBackIn.ts'

const recent = (instanceId: string, name: string) =>
	({
		instanceId,
		iconUrl: null,
		world: {
			key: `singleplayer:${name}`,
			name,
			lastPlayed: null,
			icon: null,
			displayStatus: 'normal',
			kind: {
				_tag: 'Singleplayer',
				path: name,
				gameMode: 'survival',
				hardcore: false,
				locked: false,
			},
		},
	}) as const

const scene = (steps: (scene: HtmlScene.Steps<typeof JumpBackInNoDeps>) => void) =>
	Effect.map(HtmlScene.make(JumpBackInNoDeps, {}), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('hidden', []),
		),
	)

it.effect('lists the worlds played lately, leaving out those of a gone instance', () =>
	scene((s) =>
		s
			.loaded('instances', [instance('Survival')])
			.loaded('recent', [recent('Survival', 'Castle'), recent('Deleted', 'Ruins')])
			.expect(Locator.text('Jump in'))
			.toExist()
			.expect(Locator.text('Castle'))
			.toExist()
			.expect(Locator.text('Ruins'))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Play' }))
			.expectExact(PlayInstance)
			.resolve(PlayInstance, Component.noop),
	),
)

it.effect('offers an instance that was never played, with its own Play', () =>
	scene((s) =>
		s
			.loaded('instances', [instance('Survival')])
			.loaded('recent', [])
			.expect(Locator.text('Never played'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Play' }))
			.expectExact(PlayInstance)
			.resolve(PlayInstance, Component.noop),
	),
)

it.effect('shows nothing without instances', () =>
	scene((s) =>
		s.loaded('instances', []).loaded('recent', []).expect(Locator.text('Jump in')).toBeAbsent(),
	),
)

it.effect('leaves out the worlds of hidden and locked instances', () =>
	scene((s) =>
		s
			.loaded('hidden', ['Hidden'])
			.loaded('instances', [
				instance('Survival'),
				instance('Hidden'),
				{ ...instance('Locked'), launchBlocked: true },
			])
			.loaded('recent', [
				recent('Survival', 'Castle'),
				recent('Hidden', 'Ruins'),
				recent('Locked', 'Vault'),
			])
			.expect(Locator.text('Castle'))
			.toExist()
			.expect(Locator.text('Ruins'))
			.toBeAbsent()
			.expect(Locator.text('Vault'))
			.toBeAbsent(),
	),
)

it.effect('disables Play only for the instance that is starting', () =>
	scene((s) =>
		s
			.loaded('launching', ['Survival'])
			.loaded('instances', [instance('Survival'), instance('Creative')])
			.loaded('recent', [recent('Survival', 'Castle'), recent('Creative', 'Island')])
			.expect(HtmlLocator.role('button', { name: 'Play' }))
			.toHaveCount(2)
			.expect(Locator.and(HtmlLocator.role('button', { name: 'Play' }), Locator.attr('disabled')))
			.toHaveCount(1),
	),
)
