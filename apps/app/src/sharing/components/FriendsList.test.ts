import type { Friend } from '@amberite/contracts/desktop'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { PreviewCard } from 'effect/ui/kit'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { FriendCard } from './FriendCard.ts'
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
			.expect(HtmlLocator.role('button', { name: 'Sign in' }))
			.toExist(),
	),
)

it.effect('keeps a signed-in user signed in while friends cannot be reached', () =>
	scene((s) =>
		s
			.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'offline' })
			.expect(HtmlLocator.role('status'))
			.toHaveText('Cannot reach friends right now. Amberite keeps trying.')
			.expect(HtmlLocator.role('button', { name: 'Sign in' }))
			.toHaveCount(0),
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
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Accept' }))
			.expectExact(ActOnFriend.make({ action: 'add', userId: 'ana' }))
			.resolve(ActOnFriend, { _tag: 'Acted' }),
	),
)

it.effect('keeps a closed section closed in the settings', () =>
	scene((s) =>
		s
			.loaded('friends', signedIn([online]))
			.expectMount(FocusInputOnClick({}))
			.childEmit(Accordion, 'online', { _tag: 'OnClose' })
			.expectExact(SetSectionClosed.make({ section: 'online', closed: true }))
			.resolve(SetSectionClosed, { _tag: 'Saved' }),
	),
)

it.effect('opens the card of the friend the pointer rests on, not one that only has focus', () =>
	scene((s) =>
		s
			.loaded('friends', signedIn([online]))
			.expectMount(FocusInputOnClick({}))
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
