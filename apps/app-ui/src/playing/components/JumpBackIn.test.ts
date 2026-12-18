import { I18n } from '@amberite/effect-ui/providers/i18n'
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
		steps(scene.shared(I18n, englishIntl).loaded('processes', [])),
	)

it.effect('lists the worlds played lately, leaving out those of a gone instance', () =>
	scene((s) =>
		s
			.loaded('instances', [instance('Survival')])
			.loaded('recent', [recent('Survival', 'Castle'), recent('Deleted', 'Ruins')])
			.expect(HtmlLocator.role('heading', { name: 'Jump back in' }))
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

it.effect('shows nothing before anything was played', () =>
	scene((s) =>
		s
			.loaded('instances', [instance('Survival')])
			.loaded('recent', [])
			.expect(HtmlLocator.role('heading', { name: 'Jump back in' }))
			.toBeAbsent(),
	),
)
