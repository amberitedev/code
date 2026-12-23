import type { Server } from '@amberite/contracts/core'
import { InstallFailed, type WorkflowRun } from '@amberite/contracts/engine'
import { CoreOffline } from '@amberite/client-runtime/instances'
import { I18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance, onCore } from '../../playing/testInstance.ts'
import {
	CancelInstall,
	CheckServerReach,
	historyOf,
	RetryServers,
	type ServerTab,
	ServerManage,
} from './ServerManage.ts'

const core = { coreId: 'core' }
const testServer = (fields: Partial<Server> = {}) => onCore('survival', fields).server
const target = { coreId: 'core', serverId: 'survival' }

const scene = (tab: ServerTab, steps: (scene: HtmlScene.Steps<typeof ServerManage>) => void) =>
	Effect.map(
		HtmlScene.make(ServerManage, {
			cores: [{ id: 'core', name: 'Home' }],
			serverId: 'survival',
			tab,
			files: {},
		}),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.loaded('installs', target, [])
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

const failedInstall: WorkflowRun = {
	executionId: 'run-1',
	workflow: 'InstallPackToExistingInstance',
	instanceId: 'survival',
	title: '',
	icon: null,
	status: {
		_tag: 'Failed',
		error: new InstallFailed({ phase: 'downloading_content', kind: 'network', cause: null }),
	},
	phase: 'downloading_content',
	details: { type: 'empty' },
	progress: null,
}

it.effect('shows why an install failed, and cancels it', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [testServer({ installing: true })])
			.keepPending('backups')
			.loaded('installs', target, [failedInstall])
			.expect(Locator.text('The install stopped at its downloading content step.'))
			.toExist()
			.click(button('Cancel install'))
			.expectExact(CancelInstall.make({ coreId: 'core', executionId: 'run-1' }))
			.resolve(CancelInstall, { _tag: 'CancelledInstall' }),
	),
)

it.effect('the Play tab shows who is on, and checks the server from the internet', () =>
	scene('play', (s) =>
		s
			.loaded('servers', core, [testServer({ power: 'running', players: ['alice', 'bob'] })])
			.keepPending('backups')
			.expect(HtmlLocator.role('list'))
			.toHaveText('alicebob')
			.click(button('Check now'))
			.expectExact(CheckServerReach.make(target))
			.resolve(CheckServerReach, { _tag: 'CheckedReach' }),
	),
)
