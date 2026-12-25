import type { ShareMember } from '@amberite/client-runtime/queries/sharing'
import type { SearchUser } from '@amberite/contracts/backend'
import type { Friend } from '@amberite/contracts/desktop'
import { InvitePlayersModal } from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { CreateInviteLink } from '../invite-links.ts'
import { ShareFailed } from '../share-errors.ts'
import { SendFriendRequests } from './AddFriendsRow.ts'
import { InviteFriendsModalEvents, InviteFriendsModalNoDeps } from './InviteFriendsModal.ts'
import { ShareAction } from './ShareAction.ts'

const ana: Friend = {
	userId: 'ana',
	username: 'ana',
	displayName: null,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-12-01T00:00:00Z',
	presence: null,
}

const inviteTo = (members: ReadonlyArray<ShareMember>, linkWorks: boolean) =>
	Effect.map(
		HtmlScene.make(InviteFriendsModalNoDeps, {
			instanceId: 'Skyblock',
			name: 'Skyblock',
			link: { inviteId: 'abc', expiresAt: DateTime.makeUnsafe(86_400_000), maxUses: 10 },
			linkWorks,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('friends', { userId: 'me', friends: [ana], blocked: [], connection: 'online' })
				.loaded('members', members),
	)
const inviting = inviteTo([], true)

const invite = (user: SearchUser) =>
	ShareAction.make({ instanceId: 'Skyblock', change: { _tag: 'Invite', user } })

it.effect('someone found by name is asked to be friends too', () => {
	const bo = { id: 'bo', username: 'bo', displayName: null, avatarUrl: null }
	return Effect.map(inviting, (scene) =>
		scene
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Invited', user: bo, searched: true })
			.expectExact(invite(bo), SendFriendRequests.make({ users: [bo] }))
			.resolve(ShareAction, Component.noop)
			.resolve(SendFriendRequests, []),
	)
})

it.effect('a friend found by name is only invited', () => {
	const found = { id: 'ana', username: 'ana', displayName: null, avatarUrl: null }
	return Effect.map(inviting, (scene) =>
		scene
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Invited', user: found, searched: true })
			.expectExact(invite(found))
			.resolve(ShareAction, Component.noop),
	)
})

it.effect('a link that could not be changed keeps its editor open', () =>
	Effect.map(inviting, (scene) =>
		scene
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'ToggledLinkEditor', open: true })
			.childEmit(InvitePlayersModal, 'invite', {
				_tag: 'SavedLink',
				maxAgeSeconds: 3600,
				maxUses: 5,
			})
			.expectExact(CreateInviteLink)
			.fail(CreateInviteLink, new ShareFailed({ kind: 'other', reason: 'No room' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Failed to update invite link',
						text: 'No room',
						type: 'error',
					},
				}),
			)
			.check((current) =>
				expect(current.view()).toMatchObject({ props: { editingLink: true } }),
			),
	),
)

it.effect('cancelling an invite asks first only when sharing would end with it', () =>
	Effect.gen(function* () {
		const pending = {
			id: 'ana',
			username: 'ana',
			displayName: null,
			avatarUrl: null,
			joinedAt: null,
			lastPlayed: null,
			method: 'direct' as const,
		}
		const cancelled = { _tag: 'Cancelled', userId: 'ana' } as const
		const last = yield* inviteTo([pending], false)
		last
			.childEmit(InvitePlayersModal, 'invite', cancelled)
			.emitted(InviteFriendsModalEvents.CancelledLast({ member: pending }))

		const others = { ...pending, id: 'bo', username: 'bo', joinedAt: '2026-01-01T00:00:00Z' }
		for (const scene of [
			yield* inviteTo([pending], true),
			yield* inviteTo([pending, others], false),
		])
			scene
				.childEmit(InvitePlayersModal, 'invite', cancelled)
				.expectExact(
					ShareAction.make({
						instanceId: 'Skyblock',
						change: { _tag: 'Remove', userId: 'ana', othersPending: false },
					}),
				)
				.resolve(ShareAction, Component.noop)
	}),
)
