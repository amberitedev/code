import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { FollowServer, ServerPush } from './ServerPush.ts'

const scene = (players: number, steps: (scene: HtmlScene.Steps<typeof ServerPush>) => void) =>
	Effect.map(
		HtmlScene.make(ServerPush, {
			coreId: 'core',
			serverId: 'survival',
			instanceId: 'pack',
			instanceName: 'Pack',
			players,
			disabled: false,
		}),
		(scene) => steps(scene),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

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
	scene(0, (s) =>
		s
			.click(button('Push update'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' })
			.expectExact(follow(true))
			.resolve(FollowServer, { _tag: 'Followed', restart: true })
			.sent(Notifications, pushed('A running server restarts to apply it.')),
	),
)

it.effect('asks before pushing to a server with players on, then applies on its next stop', () =>
	scene(1, (s) =>
		s
			.click(button('Push update'))
			.click(button('Apply on next stop'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' })
			.expectExact(follow(false))
			.resolve(FollowServer, { _tag: 'Followed', restart: false })
			.sent(Notifications, pushed('A running server takes it the next time it stops.')),
	),
)

it.effect('sends nothing when the push is cancelled at either step', () =>
	scene(1, (s) =>
		s
			.click(button('Push update'))
			.click(button('Cancel'))
			.expectNone()
			.click(button('Push update'))
			.click(button('Restart now'))
			.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: null })
			.expectNone(),
	),
)
