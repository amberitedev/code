import { describe, expect, it } from '@effect/vitest'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { ActionFailed } from '../../playing/commands.ts'
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { PlayServer } from '../play.ts'
import { ChangePlayer, PrepareInvites } from '../players.ts'
import { secondsLeft } from './InviteLinkEditor.ts'
import { candidatesOf, InvitePlayersModal } from './InvitePlayersModal.ts'
import { ServerPlay } from './ServerPlay.ts'

const { server } = onCore('smp', { sharedInstanceId: 'share' })
const props = { coreId: 'core', server, isOwner: true }
const bob = {
	id: 'bob',
	username: 'Bob',
	avatarUrl: null,
	joinedAt: null,
	lastPlayed: null,
	method: 'direct' as const,
}

const scene = (unshared: boolean, steps: (scene: HtmlScene.Steps<typeof ServerPlay>) => void) =>
	Effect.map(HtmlScene.make(ServerPlay, props), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('players', [bob])
				.loaded('preview', {
					diffs: unshared ? [{ type: 'added', projectId: null, name: 'Sodium' } as never] : [],
				} as never)
				.expectMount(Locator.className('self-stretch'), FocusInputOnClick({})),
		),
	)

const button = (name: string) => HtmlLocator.role('button', { name })
const play = PlayServer.make({ coreId: 'core', server })

describe('Play server', () => {
	it.effect('pushes unshared changes first, and plays once they are out', () =>
		scene(true, (s) =>
			s
				.click(button('Play server'))
				.expectNone()
				.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' })
				.expectExact(play)
				.resolve(PlayServer, { _tag: 'NeedsUpdate', instanceId: 'pack' })
				.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: true })
				.expectExact(play)
				.fail(PlayServer, new ActionFailed({ reason: 'The server stopped.' }))
				.sent(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: 'Could not play the server',
							text: 'The server stopped.',
							type: 'error',
						},
					}),
				),
		),
	)

	it.effect('does not play when the push is called off', () =>
		scene(true, (s) =>
			s
				.click(button('Play server'))
				.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: null })
				.expectNone(),
		),
	)
})

it.effect('inviting readies the server first', () =>
	scene(false, (s) =>
		s
			.click(button('Invite players'))
			.expectExact(PrepareInvites.make({ coreId: 'core', server, players: 1 }))
			.resolve(PrepareInvites, Component.noop)
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Closed' }),
	),
)

it.effect('removes a player only after asking', () =>
	scene(false, (s) =>
		s
			.click(button('Revoke access for Bob'))
			.expectNone()
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(
				ChangePlayer.make({
					coreId: 'core',
					server,
					user: { id: 'bob', username: 'Bob', avatarUrl: null },
					remove: true,
				}),
			)
			.resolve(ChangePlayer, Component.noop),
	),
)

it('lists friends first, then the invited who are not friends', () => {
	const friend = (userId: string, accepted: boolean) =>
		({ userId, username: userId, avatarUrl: null, accepted }) as never
	expect(
		candidatesOf(
			[friend('ann', true), friend('bob', true), friend('cy', false)],
			[bob, { ...bob, id: 'dee', username: 'dee', joinedAt: '2026-12-01T00:00:00Z' }],
		).map(({ id, status }) => [id, status]),
	).toEqual([
		['ann', 'available'],
		['bob', 'pending'],
		['dee', 'added'],
	])
})

it('reads the time a link has left as the preset it is close to', () => {
	const now = Date.parse('2026-12-01T00:00:00Z')
	const left = (seconds: number) =>
		secondsLeft(DateTime.formatIso(DateTime.makeUnsafe(now + seconds * 1000)), now)
	expect(left(24 * 3600 - 60)).toBe(24 * 3600)
	expect(left(2 * 24 * 3600)).toBe(2 * 24 * 3600)
	expect(left(60)).toBe(3600)
})
