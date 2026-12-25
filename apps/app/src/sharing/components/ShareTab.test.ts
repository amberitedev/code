import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { SharedInstanceUnavailable } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance } from '../../playing/testInstance.ts'
import { CreateInviteLink } from '../invite-links.ts'
import { ShareFailed } from '../share-errors.ts'
import { InviteFriendsModal } from './InviteFriendsModal.ts'
import { ShareAction } from './ShareAction.ts'
import { ShareTabNoDeps } from './ShareTab.ts'

const shared = instance('Skyblock', {
	sharedInstance: {
		id: 'share',
		role: 'owner',
		managerId: null,
		serverManagerName: null,
		serverManagerIconUrl: null,
		linkedUserId: null,
		status: 'upToDate',
		appliedVersion: 1,
		latestVersion: 1,
		restoredFromRemote: false,
	},
})

const scene = (steps: (scene: HtmlScene.Steps<typeof ShareTabNoDeps>) => void) =>
	Effect.map(HtmlScene.make(ShareTabNoDeps, { instanceId: 'Skyblock' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'online' }),
		),
	)

const ana = {
	id: 'ana',
	username: 'ana',
	displayName: null,
	avatarUrl: null,
	joinedAt: '2026-01-01T00:00:00Z',
	lastPlayed: null,
	method: 'direct' as const,
}
const bo = { ...ana, id: 'bo', username: 'bo', joinedAt: null }

const link = { inviteId: 'abc', expiresAt: DateTime.makeUnsafe(0), maxUses: 10 }

it.effect('inviting makes a link first, which shares an instance that has no share', () =>
	scene((s) =>
		s
			.loaded('instance', instance('Skyblock'))
			.loaded('members', [])
			.click(HtmlLocator.role('button', { name: 'Invite friends' }))
			.expectExact(
				CreateInviteLink.make({
					instanceId: 'Skyblock',
					maxAgeSeconds: null,
					maxUses: 10,
					replaces: null,
				}),
			)
			.resolve(CreateInviteLink, link)
			.childEmit(InviteFriendsModal, 'invite', { _tag: 'Closed' }),
	),
)

it.effect('an instance from a modpack file is unlinked before it is shared', () =>
	scene((s) =>
		s
			.loaded(
				'instance',
				instance('Skyblock', {
					link: {
						_tag: 'ImportedModpack',
						projectId: null,
						versionId: null,
						name: null,
						versionNumber: null,
						filename: 'pack.mrpack',
					},
				}),
			)
			.loaded('members', [])
			.click(HtmlLocator.role('button', { name: 'Invite friends' }))
			.click(HtmlLocator.role('button', { name: 'Unlink' }))
			.expectExact(ShareAction.make({ instanceId: 'Skyblock', change: { _tag: 'UnlinkModpack' } }))
			.resolve(ShareAction, Component.noop)
			.expectExact(CreateInviteLink)
			.fail(CreateInviteLink, new ShareFailed({ kind: 'network', reason: 'offline' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Network error',
						text: 'Unable to connect to shared instances API',
						type: 'error',
					},
				}),
			),
	),
)

// Narrow windows draw the same people as cards, so a button is there twice.
const removeAna = HtmlLocator.role('button', { name: 'Revoke access for ana' }).pipe(
	Locator.inside(HtmlLocator.role('table')),
)

it.effect(
	'an owner removes a member once they confirm, telling the backend someone invited is still pending',
	() =>
		scene((s) =>
			s
				.loaded('instance', shared)
				.loaded('members', [ana, bo])
				.loaded('links', [])
				.expectMount(FocusInputOnClick({}))
				.click(removeAna)
				.click(HtmlLocator.role('button', { name: 'Revoke access' }))
				.expectExact(
					ShareAction.make({
						instanceId: 'Skyblock',
						change: { _tag: 'Remove', userId: 'ana', othersPending: true },
					}),
				)
				.resolve(ShareAction, Component.noop),
		),
)

const lastUser = Locator.text('This is the last user', { exact: false })

it.effect('removing the last member ends sharing only while no invite link works', () =>
	Effect.gen(function* () {
		const usable = { id: 'abc', expiration: DateTime.makeUnsafe('2999-01-01'), maxUses: 10 }
		yield* scene((s) =>
			s
				.loaded('instance', shared)
				.loaded('members', [ana])
				.loaded('links', [{ ...usable, uses: 1 }])
				.expectMount(FocusInputOnClick({}))
				.click(removeAna)
				.expect(lastUser)
				.toBeAbsent(),
		)
		yield* scene((s) =>
			s
				.loaded('instance', shared)
				.loaded('members', [ana])
				.loaded('links', [{ ...usable, uses: 10 }])
				.expectMount(FocusInputOnClick({}))
				.click(removeAna)
				.expect(lastUser)
				.toExist(),
		)
	}),
)

it.effect('the warning that sharing ends shows until a link is known to work', () =>
	scene((s) =>
		s
			.loaded('instance', shared)
			.loaded('members', [ana])
			.loadFailed('links', new SharedInstanceUnavailable({ reason: 'deleted', message: 'gone' }))
			.expectMount(FocusInputOnClick({}))
			.click(removeAna)
			.expect(lastUser)
			.toExist()
			.loaded('links', [
				{ id: 'abc', expiration: DateTime.makeUnsafe('2999-01-01'), maxUses: 10, uses: 1 },
			])
			.expect(lastUser)
			.toBeAbsent(),
	),
)

it.effect('cancelling the invite that keeps the share asks first', () =>
	scene((s) =>
		s
			.loaded('instance', shared)
			.loaded('members', [bo])
			.loaded('links', [])
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Invite friends' }))
			.resolve(CreateInviteLink, link)
			.childEmit(InviteFriendsModal, 'invite', { _tag: 'CancelledLast', member: bo })
			.expect(lastUser)
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Revoke access' }))
			.expectExact(
				ShareAction.make({
					instanceId: 'Skyblock',
					change: { _tag: 'Remove', userId: 'bo', othersPending: false },
				}),
			)
			.resolve(ShareAction, Component.noop),
	),
)

it.effect('says why the members did not load', () =>
	scene((s) =>
		s
			.loaded('instance', shared)
			.loaded('links', [])
			.loadFailed('members', new SharedInstanceUnavailable({ reason: 'deleted', message: 'gone' }))
			.expect(Locator.text('Shared instance unavailable'))
			.toExist()
			.expect(Locator.text('Unable to connect'))
			.toBeAbsent(),
	),
)
