import type { ServerOnCore } from '@amberite/client-runtime/instanceList'
import type { Server } from '@amberite/contracts/core'
import type { WorldKind } from '@amberite/contracts/engine'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { describe, expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Menu } from 'effect/ui/kit'

import { englishIntl } from '../../i18n.ts'
import { RemoveWorld } from '../instanceWorldList.ts'
import { instance } from '../testInstance.ts'
import type { WorldWithIcon } from '../worlds.ts'
import { InstanceWorldsNoDeps, serverRows } from './InstanceWorlds.ts'

const world: WorldWithIcon = {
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
}
const server = (
	index: number,
	address: string,
	over: Partial<Extract<WorldKind, { readonly _tag: 'Server' }>> = {},
): WorldWithIcon => ({
	...world,
	key: `server:${index}`,
	name: address,
	kind: {
		_tag: 'Server',
		index,
		serverId: null,
		source: 'localDesynced',
		address,
		packStatus: 'prompt',
		projectId: null,
		contentKind: null,
		...over,
	},
})
const linked = (ip: string): ServerOnCore => ({
	coreId: 'core',
	coreName: 'Home',
	online: true,
	server: {
		serverId: 'mine',
		name: 'My server',
		net: { ip, port: 25565, outside: null },
	} as Server,
})

describe('serverRows', () => {
	it("shows a Core's server once, with the play time of the instance's own entry", () => {
		const lastPlayed = DateTime.makeUnsafe('2026-01-01T00:00:00Z')
		const rows = serverRows(
			[server(0, 'other.net'), { ...server(1, 'home.net'), lastPlayed }],
			[linked('home.net')],
			null,
		)
		expect(rows.map(({ world }) => [world.name, world.lastPlayed])).toEqual([
			['My server', lastPlayed],
			['other.net', null],
		])
	})

	it("joins at 127.0.0.1 on the Core's own computer, still shown once", () => {
		const home = linked('home.net')
		const here = {
			...home,
			server: {
				...home.server,
				net: { ...home.server.net, gamePort: 25570, onThisComputer: true },
			},
		}
		const lastPlayed = DateTime.makeUnsafe('2026-01-01T00:00:00Z')
		const rows = serverRows(
			[server(0, '127.0.0.1:25570'), { ...server(1, 'home.net'), lastPlayed }],
			[here],
			null,
		)
		expect(rows.map(({ world }) => [world.kind.address, world.lastPlayed])).toEqual([
			['127.0.0.1:25570', lastPlayed],
		])
	})

	it("marks only the project's own server as managed", () => {
		const rows = serverRows([server(0, 'other.net'), server(1, 'play.net:25565')], [], {
			id: 'play',
			name: 'Play',
			address: 'play.net',
		})
		expect(rows.map(({ world, managed }) => [world.name, managed])).toEqual([
			['other.net', false],
			['play.net:25565', true],
		])
	})
})

const scene = (
	worlds: ReadonlyArray<WorldWithIcon>,
	steps: (scene: HtmlScene.Steps<typeof InstanceWorldsNoDeps>) => void,
) =>
	Effect.map(HtmlScene.make(InstanceWorldsNoDeps, { instanceId: 'survival' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('instances', [instance('survival', {})])
				.loaded('worlds', worlds)
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('gameVersions', [])
				.loaded('cores', []),
		),
	)

describe('the Worlds tab', () => {
	it.effect('opens on Singleplayer when there are no servers', () =>
		scene([world], (s) =>
			s
				.expectMount(FocusInputOnClick({}))
				.expect(HtmlLocator.role('tab', { name: 'Singleplayer' }))
				.toExist(),
		),
	)

	it.effect('deletes a world after asking', () =>
		scene([world], (s) =>
			s
				.expectMount(FocusInputOnClick({}))
				.childEmit(Menu, 'more:singleplayer:Castle', { _tag: 'Picked', value: 'delete' })
				.click(HtmlLocator.role('button', { name: 'Delete world' }))
				.expectExact(RemoveWorld)
				.resolve(RemoveWorld, Component.noop),
		),
	)
})
