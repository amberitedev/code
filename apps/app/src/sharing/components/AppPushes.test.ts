import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { FinishedPush, Pushes, StartedPush } from '../pushes.ts'
import { FollowServers } from '../follow-servers.ts'
import { FindShare, InstancePushNoDeps } from './AppPushes.ts'
import { PublishModal } from './PublishModal.ts'

const { server } = onCore('Survival', {
	linkedInstance: {
		id: 'Skyblock',
		name: 'Skyblock',
		sharedInstanceId: 'share',
		version: 1,
		state: 'upToDate',
		error: null,
	},
})
const other = onCore('Other', {
	linkedInstance: { ...server.linkedInstance!, id: 'Oneblock', sharedInstanceId: 'another' },
}).server
const home = {
	id: 'home',
	name: 'Home',
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-01T00:00:00Z',
}

const pushing = Effect.map(
	HtmlScene.make(InstancePushNoDeps, { instanceId: 'Skyblock', instanceName: 'Skyblock' }),
	(scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('cores', [home])
			.loadedMany('servers', [
				{ args: { coreId: 'home' }, value: [server, other, onCore('Plain').server] },
			])
			.resolve(FindShare, { sharedInstanceId: 'share', owner: true }),
)

it.effect('servers that follow the instance apply a push, and one that would not is named', () =>
	Effect.map(pushing, (scene) =>
		scene
			.childEmit(PublishModal, 'review', { _tag: 'Closed', pushed: 'share', restart: true })
			.sent(Pushes, StartedPush({ instanceId: 'Skyblock' }))
			.expectExact(
				FollowServers.make({
					servers: [{ coreId: 'home', serverId: server.serverId, name: 'Survival' }],
					instanceId: 'Skyblock',
					instanceName: 'Skyblock',
					sharedInstanceId: 'share',
					restart: true,
				}),
			)
			.resolve(FollowServers, {
				failed: [
					{
						name: 'Survival',
						problem: { sentence: 'Check that your Core is running, then try again.' },
					},
				],
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						type: 'error',
						title: 'Server not updated',
						text: 'Could not update Survival. Check that your Core is running, then try again.',
					},
				}),
			)
			.sent(Pushes, FinishedPush({ instanceId: 'Skyblock' })),
	),
)

it.effect('closing the review without pushing leaves the servers alone', () =>
	Effect.map(pushing, (scene) =>
		scene
			.childEmit(PublishModal, 'review', { _tag: 'Closed', pushed: null })
			.sent(Pushes, FinishedPush({ instanceId: 'Skyblock' })),
	),
)
