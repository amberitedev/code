import type { ShareMember } from '@amberite/client-runtime/queries/sharing'
import type { Friend } from '@amberite/contracts/desktop'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { InvitePlayersModal } from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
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

const invite = (userId: string) =>
	ShareAction.make({ instanceId: 'Skyblock', change: { _tag: 'Invite', userId } })

it.effect('someone found by name is asked to be friends too', () => {
	const bo = { id: 'bo', username: 'bo', displayName: null, avatarUrl: null }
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
				user: { id: 'ana', username: 'ana', displayName: null, avatarUrl: null },
				searched: true,
			})
			.expectExact(invite('ana'))
			.resolve(ShareAction, Component.noop),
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

it.effect('a friend who goes by another name shows their Minecraft name too', () =>
	Effect.map(
		HtmlScene.make(InvitePlayersModal, {
			open: true,
			header: 'Share Skyblock',
			friends: [
				{
					id: 'ana',
					username: 'ana',
					displayName: 'Ana Banana',
					avatarUrl: null,
					online: false,
					status: 'available',
				},
			],
			found: [],
			canInvite: true,
			link: null,
			linkMaxUsesLimit: 10,
			editingLink: false,
			savingLink: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expectMount(FocusInputOnClick({}))
				.expect(Locator.text('Ana Banana'))
				.toExist()
				.expect(Locator.text('ana'))
				.toExist(),
	),
)
