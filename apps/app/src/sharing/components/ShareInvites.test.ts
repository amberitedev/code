import type { Notification } from '@amberite/contracts/backend'
import { IntoPopupPanel } from '@amberite/ui/components/nav/PopupNotificationPanel'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { ShareFailed } from '../share-errors.ts'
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
	invited_by: 'ana-id',
	invited_by_username: 'ana_mc',
	invited_by_display_name: 'Ana',
})

it('reads each share invite once from the notifications and leaves the rest', () => {
	const again = notification('n3', invite.body)
	expect(invites([notification('n2', { type: 'friend_request' }), again, invite])).toEqual([
		{
			notificationId: 'n1',
			sharedInstanceId: 'share',
			name: 'Skyblock',
			icon: null,
			iconConfig: null,
			inviterId: 'ana-id',
			inviter: { username: 'ana_mc', name: 'Ana (ana_mc)' },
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
			.expectMount(IntoPopupPanel({}))
			.expect(HtmlLocator.role('status'))
			.toHaveText(/Ana \(ana_mc\) invited you to Skyblock instance/)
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
			.expectMount(IntoPopupPanel({}))
			.click(HtmlLocator.role('button', { name: 'Review' }))
			.childEmit(JoinShare, 'n1', JoinShareEvents.Accepted({ preview, sandbox: false }))
			.expectExact(InstallShare)
			.expect(HtmlLocator.role('status'))
			.toBeAbsent()
			.fail(InstallShare, new ShareFailed({ kind: 'network', reason: 'No connection' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Network error',
						text: 'Unable to connect to shared instances API',
						type: 'error',
					},
				}),
			)
			.expect(HtmlLocator.role('status'))
			.toExist()
			.expectMount(IntoPopupPanel({})),
	),
)

it.effect('hides an invite to a share already on this machine', () =>
	Effect.map(HtmlScene.make(ShareInvitesNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('installed', ['share'])
			.loaded('notifications', [invite])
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
			.expectMount(IntoPopupPanel({}))
			.click(HtmlLocator.role('button', { name: 'Review' }))
			.childEmit(JoinShare, 'n1', JoinShareEvents.Closed({ deleted: true }))
			.expectExact(AnswerInvite.make({ invite: invites([invite])[0]!, outcome: 'read' }))
			.resolve(AnswerInvite, undefined as never),
	),
)
