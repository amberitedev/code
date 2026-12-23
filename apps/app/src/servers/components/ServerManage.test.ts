import type { Server } from '@amberite/contracts/core'
import { InstallFailed, type WorkflowRun } from '@amberite/contracts/engine'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import {
	CancelInstall,
	CheckServerReach,
	FollowServer,
	type ServerTab,
	ServerManage,
	SetServerPower,
} from './ServerManage.ts'

const server = (overrides: Partial<Server> = {}): Server => ({
	serverId: 'survival',
	name: 'Survival',
	ownerId: 'alice',
	net: { ip: '192.168.1.5', port: 25565, outside: null, gamePort: 25565 },
	installing: false,
	needsSetup: false,
	loader: 'fabric',
	loaderVersion: '0.16.0',
	gameVersion: '1.21.1',
	upstream: null,
	icon: null,
	power: 'stopped',
	runningSince: null,
	linkedInstance: null,
	uploadedModpack: null,
	sharedInstanceId: null,
	reachability: null,
	players: null,
	memoryMb: 4096,
	memoryUsedMb: null,
	cpuPercent: null,
	createdAt: DateTime.makeUnsafe(0),
	updateChannel: 'release',
	eulaAccepted: true,
	...overrides,
})

const core = { coreId: 'core' }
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
					.loaded('reachable', core, 'online'),
			),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('starts a stopped server, and offers Stop once it runs', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [server()])
			.expectMount(TrackRows({}))
			.expect(button('Stop'))
			.toBeAbsent()
			.click(button('Start'))
			.expectExact(SetServerPower.make({ ...target, action: 'start' }))
			.resolve(SetServerPower, { _tag: 'ChangedPower' })
			.loaded('servers', core, [server({ power: 'running' })])
			.expect(button('Stop'))
			.toExist()
			.expect(button('Start'))
			.toBeAbsent(),
	),
)

it.effect('holds power changes while its Core is not reached', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [server()])
			.expectMount(TrackRows({}))
			.loaded('reachable', core, 'offline')
			.expect(Locator.text('Core not reachable', { exact: false }))
			.toExist()
			.expect(button('Start'))
			.toBeDisabled()
			.loaded('reachable', core, 'online')
			.expect(button('Start'))
			.toBeDisabled(false),
	),
)

const linked = (players: ReadonlyArray<string> | null) =>
	server({
		power: players === null ? 'stopped' : 'running',
		players,
		linkedInstance: {
			id: 'pack',
			name: 'Pack',
			state: 'upToDate',
			error: null,
			sharedInstanceId: 'share',
			version: 1,
		},
	})

const pushed = (text: string) =>
	NotificationChange.Added({ notification: { title: 'Update pushed', text, type: 'success' } })

const follow = (restart: boolean) =>
	FollowServer.make({
		serverId: 'survival',
		follow: {
			coreId: 'core',
			instanceId: 'pack',
			instanceName: 'Pack',
			sharedInstanceId: 'share',
		},
		restart,
	})

it.effect('pushes the instance a server follows, then has the server apply it', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [linked(null)])
			.expectMount(TrackRows({}))
			.click(button('Push update'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' })
			.expectExact(follow(true))
			.resolve(FollowServer, { _tag: 'Followed', restart: true })
			.sent(Notifications, pushed('A running server restarts to apply it.')),
	),
)

it.effect('asks before pushing to a server with players on, then applies on its next stop', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [linked(['alice'])])
			.expectMount(TrackRows({}))
			.click(button('Push update'))
			.click(button('Apply on next stop'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' })
			.expectExact(follow(false))
			.resolve(FollowServer, { _tag: 'Followed', restart: false })
			.sent(Notifications, pushed('A running server takes it the next time it stops.')),
	),
)

it.effect('sends nothing when the push is cancelled at either step', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [linked(['alice'])])
			.expectMount(TrackRows({}))
			.click(button('Push update'))
			.click(button('Cancel'))
			.expect(button('Restart now'))
			.toBeAbsent()
			.click(button('Push update'))
			.click(button('Restart now'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: null })
			.expect(button('Push update'))
			.toExist(),
	),
)

it.effect('says when the server is on none of your Cores', () =>
	scene('overview', (s) =>
		s
			.loaded('servers', core, [])
			.expect(Locator.text('Server not found'))
			.toExist()
			.expect(button('Start'))
			.toBeAbsent(),
	),
)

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
			.loaded('servers', core, [server({ installing: true })])
			.expectMount(TrackRows({}))
			.loaded('installs', target, [failedInstall])
			.expect(Locator.text('The install stopped at its downloading content step.'))
			.toExist()
			.click(button('Cancel install'))
			.expectExact(CancelInstall.make({ coreId: 'core', executionId: 'run-1' }))
			.resolve(CancelInstall, { _tag: 'ChangedPower' }),
	),
)

it.effect('the Play tab shows who is on, and checks the server from the internet', () =>
	scene('play', (s) =>
		s
			.loaded('servers', core, [server({ power: 'running', players: ['alice', 'bob'] })])
			.expectMount(TrackRows({}))
			.expect(HtmlLocator.role('list'))
			.toHaveText('alicebob')
			.click(button('Check now'))
			.expectExact(CheckServerReach.make(target))
			.resolve(CheckServerReach, { _tag: 'CheckedReach' }),
	),
)
