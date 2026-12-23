import type { Notification } from '@amberite/contracts/backend'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { ActionFailed } from '../../playing/commands.ts'
import { InstallShare, JoinShare, JoinShareEvents } from './JoinShare.ts'
import { AnswerInvite, ShareInvitesNoDeps, invites } from './ShareInvites.ts'

const notification = (id: string, body: Notification['body']): Notification => ({
	id,
	userId: 'me',
	read: false,
	created: '2026-01-01T00:00:00Z',
	body,
	name: '',
	text: '',
	link: '',
	actions: [],
})

const invite = notification('n1', {
	type: 'shared_instance_invite',
	shared_instance_id: 'share',
	shared_instance_name: 'Skyblock',
	invited_by_username: 'ana',
})

it('reads share invites from the notifications and leaves the rest', () => {
	expect(invites([notification('n2', { type: 'friend_request' }), invite])).toEqual([
		{
			notificationId: 'n1',
			sharedInstanceId: 'share',
			name: 'Skyblock',
			inviter: 'ana',
			avatar: null,
		},
	])
})

it.effect('turns an invite down', () =>
	Effect.map(HtmlScene.make(ShareInvitesNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('notifications', [invite])
			.loaded('installed', [])
			.expect(HtmlLocator.role('status'))
			.toHaveText(/Skyblock.*ana invited you to play/)
			.click(HtmlLocator.role('button', { name: 'Decline' }))
			.expectExact(AnswerInvite.make({ invite: invites([invite])[0]!, outcome: 'declined' }))
			.resolve(AnswerInvite, undefined as never),
	),
)

const preview = {
	sharedInstanceId: 'share',
	name: 'Skyblock',
	loader: 'fabric' as const,
	gameVersion: '1.21.1',
	iconUrl: null,
	modCount: 3,
	contentVersionIds: [],
	externalFiles: [],
	managerId: null,
	serverManagerName: null,
	serverManagerIconUrl: null,
	instanceIconUrl: null,
	instanceIconConfig: null,
	inviter: null,
	installed: null,
}

it.effect('an accepted invite is gone at the click, and comes back when its install fails', () =>
	Effect.map(HtmlScene.make(ShareInvitesNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('notifications', [invite])
			.loaded('installed', [])
			.click(HtmlLocator.role('button', { name: 'Review' }))
			.childEmit(JoinShare, 'n1', JoinShareEvents.Accepted({ preview, sandbox: false }))
			.expectExact(InstallShare)
			.expect(HtmlLocator.role('status'))
			.toBeAbsent()
			.fail(InstallShare, new ActionFailed({ reason: 'No connection' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Could not install the shared instance',
						text: 'No connection',
						type: 'error',
					},
				}),
			)
			.expect(HtmlLocator.role('status'))
			.toExist(),
	),
)

it.effect('hides an invite to a share already on this machine', () =>
	Effect.map(HtmlScene.make(ShareInvitesNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('notifications', [invite])
			.loaded('installed', ['share'])
			.expect(HtmlLocator.role('status'))
			.toBeAbsent(),
	),
)

it.effect('an invite to a share that was deleted is read once the user has seen that', () =>
	Effect.map(HtmlScene.make(ShareInvitesNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('notifications', [invite])
			.loaded('installed', [])
			.click(HtmlLocator.role('button', { name: 'Review' }))
			.childEmit(JoinShare, 'n1', JoinShareEvents.Closed({ deleted: true }))
			.expectExact(AnswerInvite.make({ invite: invites([invite])[0]!, outcome: 'read' }))
			.resolve(AnswerInvite, undefined as never),
	),
)
