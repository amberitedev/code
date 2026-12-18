import { Accordion } from '@amberite/effect-ui/components/base/Accordion'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { ActOnFriend, FriendsListNoDeps, SetSectionClosed } from './FriendsList.ts'

const scene = (steps: (scene: HtmlScene.Steps<typeof FriendsListNoDeps>) => void) =>
	Effect.map(HtmlScene.make(FriendsListNoDeps, {}), (scene) =>
		steps(scene.shared(I18n, englishIntl).loaded('settings', clientSettings)),
	)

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
			.expectMount(FocusInputOnClick({}))
			.expect(HtmlLocator.role('status'))
			.toHaveText('Cannot reach friends right now. Amberite keeps trying.')
			.expect(HtmlLocator.role('button', { name: 'Sign in' }))
			.toHaveCount(0),
	),
)

it.effect('accepts a friend request from the requests list', () =>
	scene((s) =>
		s
			.loaded('friends', {
				userId: 'me',
				friends: [
					{
						userId: 'ana',
						username: 'ana',
						avatarUrl: null,
						accepted: false,
						incoming: true,
						created: '2026-01-01T00:00:00Z',
						presence: null,
					},
				],
				blocked: [],
				connection: 'online',
			})
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: '1 friend request' }))
			.click(HtmlLocator.role('button', { name: 'Accept' }))
			.expectExact(ActOnFriend.make({ action: 'add', userId: 'ana' }))
			.resolve(ActOnFriend, { _tag: 'Acted' }),
	),
)

const online = {
	userId: 'ana',
	username: 'ana',
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T00:00:00Z',
	presence: { playing: null },
}

it.effect('keeps a closed section closed in the settings', () =>
	scene((s) =>
		s
			.loaded('friends', { userId: 'me', friends: [online], blocked: [], connection: 'online' })
			.expectMount(FocusInputOnClick({}))
			.childEmit(Accordion, 'online', { _tag: 'OnClose' })
			.expectExact(SetSectionClosed.make({ section: 'online', closed: true }))
			.resolve(SetSectionClosed, { _tag: 'Saved' }),
	),
)
