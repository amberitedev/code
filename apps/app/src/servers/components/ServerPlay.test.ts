import { describe, it } from '@effect/vitest'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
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
import { InviteServerPlayersModal } from './InviteServerPlayersModal.ts'
import { ServerPlay } from './ServerPlay.ts'

const { server } = onCore('smp', { sharedInstanceId: 'share' })
const props = { coreId: 'core', server, isOwner: true }
const bob = {
	id: 'bob',
	username: 'bob_mc',
	displayName: 'Bob',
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
				.loaded('players', { players: [bob], links: [] })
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
							title: 'An error occurred',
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
			.childEmit(InviteServerPlayersModal, 'invite', { _tag: 'Closed' }),
	),
)

it.effect('removes a player only after asking', () =>
	scene(false, (s) =>
		s
			.click(button('Revoke access for Bob').pipe(Locator.inside(Locator.tag('table'))))
			.expectNone()
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(
				ChangePlayer.make({
					coreId: 'core',
					server,
					user: { id: 'bob', username: 'Bob', displayName: 'Bob', avatarUrl: null },
					remove: true,
				}),
			)
			.resolve(ChangePlayer, Component.noop),
	),
)
