import type { ListedCore } from '@amberite/contracts/backend'
import type { Server } from '@amberite/contracts/core'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { InstancePushButtonNoDeps, PushToServers } from './InstancePushButton.ts'
import { PublishModal } from './PublishModal.ts'

const home: ListedCore = {
	id: 'home',
	name: 'Home',
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-01T00:00:00Z',
}

const following = (id: string): Server['linkedInstance'] => ({
	id,
	name: 'Skyblock',
	state: 'upToDate',
	error: null,
	sharedInstanceId: 'share',
	version: 1,
})

const scene = (
	servers: ReadonlyArray<Server>,
	steps: (scene: HtmlScene.Steps<typeof InstancePushButtonNoDeps>) => void,
) =>
	Effect.map(
		HtmlScene.make(InstancePushButtonNoDeps, { instanceId: 'mine', instanceName: 'Skyblock' }),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.loaded('cores', [home])
					.loaded('servers', { coreId: 'home' }, servers),
			),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

const told = (text: string) =>
	NotificationChange.Added({ notification: { type: 'success', title: 'Update pushed', text } })

const push = (players: number, restart: boolean) =>
	PushToServers.make({
		instanceId: 'mine',
		instanceName: 'Skyblock',
		sharedInstanceId: 'share',
		servers: [{ coreId: 'home', serverId: 'Follower', name: 'Follower', players }],
		restart,
	})

it.effect('a push reaches the servers that follow the instance, and no others', () =>
	scene(
		[
			onCore('Follower', { linkedInstance: following('mine') }).server,
			onCore('Other', { linkedInstance: following('theirs') }).server,
			onCore('Plain').server,
		],
		(s) =>
			s
				.click(button('Push update'))
				.childEmit(PublishModal, 'publish', { _tag: 'Closed', pushed: 'share' })
				.expectExact(push(0, true))
				.resolve(PushToServers, { _tag: 'Followed', restart: true, failed: [], problem: '' })
				.sent(Notifications, told('A running server restarts to apply it.')),
	),
)

it.effect('asks before a restart that disconnects players', () =>
	scene([onCore('Follower', { linkedInstance: following('mine'), players: ['ana'] }).server], (s) =>
		s
			.click(button('Push update'))
			.click(button('Apply on next stop'))
			.childEmit(PublishModal, 'publish', { _tag: 'Closed', pushed: 'share' })
			.expectExact(push(1, false))
			.resolve(PushToServers, { _tag: 'Followed', restart: false, failed: [], problem: '' })
			.sent(Notifications, told('A running server takes it the next time it stops.')),
	),
)
