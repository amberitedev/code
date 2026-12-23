import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { InstanceWorldsNoDeps, RenameWorld } from './InstanceWorlds.ts'

const world = {
	key: 'singleplayer:Castle',
	name: 'Castle',
	lastPlayed: null,
	icon: null,
	iconUrl: null,
	displayStatus: 'normal',
	kind: {
		_tag: 'Singleplayer',
		path: 'Castle',
		gameMode: 'creative',
		hardcore: false,
		locked: false,
	},
} as const

const server = (index: number, address: string) =>
	({
		key: `server:${index}`,
		name: address,
		lastPlayed: null,
		icon: null,
		iconUrl: null,
		displayStatus: 'normal',
		kind: {
			_tag: 'Server',
			index,
			serverId: null,
			source: 'userSynced',
			address,
			packStatus: 'prompt',
			projectId: null,
			contentKind: null,
		},
	}) as const

const scene = (steps: (scene: HtmlScene.Steps<typeof InstanceWorldsNoDeps>) => void) =>
	Effect.map(HtmlScene.make(InstanceWorldsNoDeps, { instanceId: 'Survival' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('worlds', [world, server(0, 'play.example.net'), server(1, 'down.example.net')])
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('instances', [])
				.loaded('pings', {
					'play.example.net': { online: 3, max: 20, ping: 42 },
					'down.example.net': null,
				})
				.expectMount(FocusInputOnClick({})),
		),
	)

it.effect("shows each server's players and ping, or that it is offline", () =>
	scene((s) =>
		s
			.expect(Locator.text('play.example.net, 3/20 online, 42 ms', { exact: false }))
			.toExist()
			.expect(Locator.text('down.example.net, Offline', { exact: false }))
			.toExist(),
	),
)

it.effect('renames a singleplayer world', () =>
	scene((s) =>
		s
			.click(HtmlLocator.role('button', { name: 'Rename world' }))
			.expectMount(
				Locator.inside(Locator.tag('form'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.type(Locator.inside(Locator.tag('form'), HtmlLocator.role('textbox')), 'Keep')
			.click(HtmlLocator.role('button', { name: 'Rename' }))
			.expectExact(RenameWorld)
			.resolve(RenameWorld, Component.noop),
	),
)
