import type { Friend } from '@amberite/contracts/desktop'
import { InvitePlayersModal } from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { SendFriendRequests } from './AddFriendsRow.ts'
import { InviteFriendsModalNoDeps } from './InviteFriendsModal.ts'
import { ShareAction } from './ShareAction.ts'

const ana: Friend = {
	userId: 'ana',
	username: 'ana',
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-12-01T00:00:00Z',
	presence: null,
}

const inviting = Effect.map(
	HtmlScene.make(InviteFriendsModalNoDeps, {
		instanceId: 'Skyblock',
		name: 'Skyblock',
		link: { inviteId: 'abc', expiresAt: DateTime.makeUnsafe(86_400_000), maxUses: 10 },
	}),
	(scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('friends', { userId: 'me', friends: [ana], blocked: [], connection: 'online' })
			.loaded('members', []),
)

const invite = (userId: string) =>
	ShareAction.make({ instanceId: 'Skyblock', change: { _tag: 'Invite', userId } })

it.effect('someone found by name is asked to be friends too', () => {
	const bo = { id: 'bo', username: 'bo', avatarUrl: null }
	return Effect.map(inviting, (scene) =>
		scene
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Invited', user: bo, searched: true })
			.expectExact(invite('bo'), SendFriendRequests.make({ users: [bo] }))
			.resolve(ShareAction, Component.noop)
			.resolve(SendFriendRequests, []),
	)
})

it.effect('a friend found by name is only invited', () =>
	Effect.map(inviting, (scene) =>
		scene
			.childEmit(InvitePlayersModal, 'invite', {
				_tag: 'Invited',
				user: { id: 'ana', username: 'ana', avatarUrl: null },
				searched: true,
			})
			.expectExact(invite('ana'))
			.resolve(ShareAction, Component.noop),
	),
)
