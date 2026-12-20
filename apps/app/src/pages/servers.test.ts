import type { ListedCore } from '@amberite/contracts/backend'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Command, Router } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { AppRoute } from '../routes.ts'
import { NewServer, NewServerEvents } from '../servers/components/NewServer.ts'
import { ServerGrid, ServerGridEvents } from '../servers/components/ServerGrid.ts'
import { ServersPage } from './servers.ts'

const home: ListedCore = {
	id: 'core',
	name: 'Home',
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-01T00:00:00Z',
}

const opened = Router.navigable(AppRoute)
	.ServerManageOverview.push({ params: { id: 'survival' } })
	.pipe(Command.asNoop)

const button = (name: string) => HtmlLocator.role('button', { name })

const scene = (steps: (scene: HtmlScene.Steps<typeof ServersPage>) => void) =>
	Effect.map(HtmlScene.make(ServersPage, {}), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.expectMount(
					OverlayScrollbarsMount({
						fade: true,
						options: { overflow: { x: 'hidden', y: 'scroll' } },
					}),
				)
				.expectMount(
					OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }),
				),
		),
	)

it.effect('asks for a Core before it offers servers', () =>
	scene((s) =>
		s
			.loaded('cores', [])
			.expect(Locator.text('Add a Core to host servers'))
			.toExist()
			.expect(button('Add Core'))
			.toExist()
			.expect(button('New server'))
			.toBeAbsent(),
	),
)

it.effect('opens the page of a server once it is made', () =>
	scene((s) =>
		s
			.loaded('cores', [home])
			.childEmit(ServerGrid, 'servers', ServerGridEvents.NewServer())
			.childEmit(
				NewServer,
				'new-server',
				NewServerEvents.Created({ coreId: 'core', serverId: 'survival' }),
			)
			.expectExact(opened)
			.resolve(opened, 'navigated'),
	),
)
