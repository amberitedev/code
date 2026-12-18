import type { Notification } from '@amberite/contracts/backend'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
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
			.expectExact(AnswerInvite.make({ invite: invites([invite])[0]!, joined: false }))
			.resolve(AnswerInvite, undefined as never),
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
