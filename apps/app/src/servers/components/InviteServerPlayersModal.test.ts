import { SearchUsers, WatchFriends } from '@amberite/client-runtime/queries/friends'
import { ServerPlayerLink, ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { InvitePlayersModal } from '@amberite/ui/components/sharing/invite-players-modal/InvitePlayersModal'
import { I18n, ProvideI18n } from '@amberite/ui/providers/i18n'
import {
	NotificationChange,
	Notifications,
	ProvideNotifications,
} from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay, HtmlScene } from 'effect/ui/html/testing'
import { ToastProvider } from 'effect/ui/kit'
import { Locator, TestHost } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { ActionFailed } from '../../playing/commands.ts'
import { onCore } from '../../playing/testInstance.ts'
import { ChangePlayer, EditPlayerLink } from '../players.ts'
import { candidatesOf, InviteServerPlayersModalNoDeps } from './InviteServerPlayersModal.ts'

const { server } = onCore('smp', { sharedInstanceId: 'share' })
const bob = {
	id: 'bob',
	username: 'Bob',
	avatarUrl: null,
	joinedAt: null,
	lastPlayed: null,
	method: 'direct' as const,
}
const bobUser = { id: 'bob', username: 'Bob', avatarUrl: null }

const scene = Effect.map(
	HtmlScene.make(InviteServerPlayersModalNoDeps, { coreId: 'core', server }),
	(scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('friends', { userId: 'me', friends: [] } as never)
			.loaded('players', [bob])
			.loaded('link', {
				id: 'link',
				expiration: '2027-01-01T00:00:00Z',
				maxUses: 10,
				uses: 0,
			} as never),
)

it.effect('invites someone and takes an invite back', () =>
	Effect.map(scene, (s) =>
		s
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Cancelled', userId: 'bob' })
			.expectExact(ChangePlayer.make({ coreId: 'core', server, user: bobUser, remove: true }))
			.resolve(ChangePlayer, Component.noop)
			.childEmit(InvitePlayersModal, 'invite', { _tag: 'Invited', user: bobUser, searched: true })
			.expectExact(ChangePlayer.make({ coreId: 'core', server, user: bobUser, remove: false }))
			.resolve(ChangePlayer, Component.noop),
	),
)

it.effect('replaces the link, and says why when it could not', () =>
	Effect.map(scene, (s) =>
		s
			.childEmit(InvitePlayersModal, 'invite', {
				_tag: 'SavedLink',
				maxAgeSeconds: 3600,
				maxUses: 5,
			})
			.expectExact(
				EditPlayerLink.make({
					coreId: 'core',
					server,
					replaces: 'link',
					maxAge: 3600,
					maxUses: 5,
				}),
			)
			.fail(EditPlayerLink, new ActionFailed({ reason: 'No connection.' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Failed to update invite link',
						text: 'No connection.',
						type: 'error',
					},
				}),
			),
	),
)

it('lists friends first, then the invited who are not friends', () => {
	const friend = (userId: string, accepted: boolean) =>
		({ userId, username: userId, avatarUrl: null, accepted, presence: null }) as never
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

it.effect('says why instead of listing nobody when the invited players did not load', () =>
	Effect.gen(function* () {
		const Invite = InviteServerPlayersModalNoDeps.pipe(
			Component.provide(
				Layer.mergeAll(
					WatchFriends.toLayer(() => Stream.never),
					SearchUsers.toLayer(() => Effect.never),
					ServerPlayers.toLayer(() => Effect.fail('No connection.')),
					ServerPlayerLink.toLayer(() => Effect.never),
					ChangePlayer.toLayer(() => Effect.never),
					EditPlayerLink.toLayer(() => Effect.never),
				),
			),
		)
		const Host = Html.component({
			name: 'Host',
			model: Schema.Null,
			message: UiSchema.TaggedEnum({}),
		}).make({
			init: () => null,
			update: ($) => $.model,
			view: (h) =>
				ProvideI18n(h, {
					props: { intl: englishIntl },
					view: () =>
						ToastProvider(h, {
							view: () =>
								ProvideNotifications(h, {
									props: { open: [] },
									view: () => Invite(h, { props: { coreId: 'core', server } }),
								}),
						}),
				}),
		})
		const play = yield* HtmlPlay.make(Host, {})
		yield* play.expect(Locator.text('Could not load invited players')).toExist()
		yield* play.expect(Locator.text('No connection.')).toExist()
		yield* play.expect(Locator.text('No friends found.')).toBeAbsent()
	}).pipe(Effect.provide(TestHost.layer())),
)
