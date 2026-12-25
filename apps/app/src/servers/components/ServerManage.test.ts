import type { Server } from '@amberite/contracts/core'
import { CoreOffline } from '@amberite/client-runtime/instances'
import { I18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component, Router } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance, onCore } from '../../playing/testInstance.ts'
import type { ServerOpens } from '../../routes.ts'
import { DeleteServer } from '../deleteServer.ts'
import { historyOf, RetryServers, type ServerTab, ServerManage } from './ServerManage.ts'
import { ServerSettingsModal } from './ServerSettingsModal.ts'
import { ServerSetupModal } from './ServerSetupModal.ts'

const core = { coreId: 'core' }
const testServer = (fields: Partial<Server> = {}) => onCore('survival', fields).server

const target = { coreId: 'core', serverId: 'survival' }

const scene = (
	tab: ServerTab,
	steps: (scene: HtmlScene.Steps<typeof ServerManage>) => void,
	open?: ServerOpens,
) =>
	Effect.map(
		HtmlScene.make(ServerManage, {
			cores: [{ id: 'core', name: 'Home' }],
			serverId: 'survival',
			tab,
			files: {},
			open,
		}),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.loaded('reachable', core, 'online')
					.loaded('accounts', { signedIn: null, saved: [] })
					.loaded('instances', []),
			),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('says when the server is on none of your Cores, or a Core did not answer', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [])
			.expect(Locator.text('Server not found'))
			.toExist()
			.loadFailed('servers', core, new CoreOffline({ coreId: 'core' }))
			.expect(Locator.text("Can't reach your Core"))
			.toExist()
			.click(button('Try again'))
			.expectExact(RetryServers.make({}))
			.resolve(RetryServers, { _tag: 'Retried' }),
	),
)

it('shows History to the owner of a share that this machine or the Core holds', () => {
	const shared = testServer({ sharedInstanceId: 'share' })
	expect(historyOf('core', shared, 'me', [])).toMatchObject({ where: 'Core' })
	expect(historyOf('core', shared, 'bob', [])).toBeNull()
	expect(historyOf('core', testServer(), 'me', [])).toBeNull()

	const linked = testServer({
		linkedInstance: {
			id: 'pack',
			name: 'Pack',
			state: 'upToDate',
			error: null,
			sharedInstanceId: 'share',
			version: 1,
		},
	})
	expect(historyOf('core', linked, 'me', [])).toBeNull()
	expect(historyOf('core', linked, 'me', [instance('pack')])).toEqual({
		where: 'Local',
		instanceId: 'pack',
	})
})

it.effect('deleting a server goes to the list, without calling it missing on the way', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [testServer()])
			.keepPending('backups')
			.childEmit(ServerSettingsModal, 'settings', { _tag: 'Deleting' })
			.expectExact(DeleteServer.make(target))
			.loaded('servers', core, [])
			.expect(Locator.text('Server not found'))
			.toBeAbsent()
			.resolve(DeleteServer, Component.noop)
			.resolve(Router.Replace, 'navigated'),
	),
)

it.effect('coming back from Browse opens the setup again, once', () =>
	scene(
		'overview',
		(s) =>
			s
				.loaded('servers', core, [testServer({ needsSetup: true })])
				.keepPending('installs')
				.keepPending('backups')
				.subscription('arrived:"setup"', { _tag: 'Arrived', open: 'setup' })
				.resolve(Router.Replace, 'navigated')
				.childEmit(ServerSetupModal, 'setup', { _tag: 'Closed' }),
		'setup',
	),
)
