import type { Friend } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { PreviewCard } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { FriendCard } from './FriendCard.ts'
import { SendFriendRequests } from './AddFriendsRow.ts'
import { FriendSearch } from './FriendSearch.ts'
import { ActOnFriend, FriendsListNoDeps, SetSectionClosed } from './FriendsList.ts'

const scene = (steps: (scene: HtmlScene.Steps<typeof FriendsListNoDeps>) => void) =>
	Effect.map(HtmlScene.make(FriendsListNoDeps, {}), (scene) =>
		steps(scene.shared(I18n, englishIntl).loaded('settings', clientSettings)),
	)

const card = HtmlLocator.role('dialog', { name: "ana's profile" })

it.effect('asks a signed-out user to sign in', () =>
	scene((s) =>
		s
			.loaded('friends', { userId: null, friends: [], blocked: [], connection: 'offline' })
			.expect(HtmlLocator.role('button', { name: 'Sign in to an Amberite account' }))
			.toExist(),
	),
)

it.effect('says friends cannot be reached, not to add some', () =>
	scene((s) =>
		s
			.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'offline' })
			.expect(HtmlLocator.role('status'))
			.toHaveText('Cannot reach friends right now. Amberite keeps trying.')
			.expect(Locator.text('Add friends'))
			.toBeAbsent(),
	),
)

const online: Friend = {
	userId: 'ana',
	username: 'ana',
	displayName: null,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T00:00:00Z',
	presence: { playing: null },
}
const signedIn = (friends: ReadonlyArray<Friend>) =>
	({ userId: 'me', friends, blocked: [], connection: 'online' }) as const

it.effect('accepts a friend request from the Requests section', () =>
	scene((s) =>
		s
			.loaded('friends', signedIn([{ ...online, accepted: false, incoming: true, presence: null }]))
			.click(HtmlLocator.role('button', { name: 'Accept' }))
			.expectExact(ActOnFriend.make({ action: 'add', userId: 'ana' }))
			.resolve(ActOnFriend, { _tag: 'Acted' }),
	),
)

it.effect('keeps a closed section closed in the settings', () =>
	scene((s) =>
		s
			.loaded('friends', signedIn([online]))
			.childEmit(Accordion, 'online', { _tag: 'OnClose' })
			.expectExact(SetSectionClosed.make({ section: 'online', closed: true }))
			.resolve(SetSectionClosed, { _tag: 'Saved' }),
	),
)

it.effect('opens the card of the friend the pointer rests on, not one that only has focus', () =>
	scene((s) =>
		s
			.loaded('friends', signedIn([online]))
			.childEmit(PreviewCard, {
				_tag: 'RequestedOpen',
				triggerId: 'friend-ana',
				reason: 'trigger-focus',
			})
			.expect(card)
			.toHaveCount(0)
			.childEmit(PreviewCard, {
				_tag: 'RequestedOpen',
				triggerId: 'friend-ana',
				reason: 'trigger-hover',
			})
			.givenChild(PreviewCard, { mounted: true })
			.childEmit(FriendCard, 'ana', { _tag: 'Removed' })
			.expectExact(ActOnFriend.make({ action: 'remove', userId: 'ana' }))
			.resolve(ActOnFriend, { _tag: 'Acted' }),
	),
)

it.effect('opens the card of a friend picked from the search, also with their section closed', () =>
	Effect.map(HtmlScene.make(FriendsListNoDeps, {}), (scene) => {
		scene
			.shared(I18n, englishIntl)
			.loaded('settings', { ...clientSettings, friendsOnlineCollapsed: true })
			.loaded('friends', signedIn([online]))
			.childEmit(FriendSearch, { _tag: 'OpenFriend', userId: 'ana' })
			.givenChild(PreviewCard, { mounted: true })
			.childEmit(FriendCard, 'ana', { _tag: 'Removed' })
			.expectExact(ActOnFriend.make({ action: 'remove', userId: 'ana' }))
			.resolve(ActOnFriend, { _tag: 'Acted' })
	}),
)

it.effect('sends a request to someone picked from the search', () =>
	scene((s) => {
		const user = { id: 'bo', username: 'bo', displayName: null, avatarUrl: null }
		s.loaded('friends', signedIn([online]))
			.childEmit(FriendSearch, { _tag: 'AddPerson', user })
			.expectExact(SendFriendRequests.make({ users: [user] }))
			.resolve(SendFriendRequests, [])
	}),
)
