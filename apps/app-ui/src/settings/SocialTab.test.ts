import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { ActOnFriend } from '../sharing/components/FriendsList.ts'
import { SetSocialPreferences, SocialTabNoDeps } from './SocialTab.ts'

const scene = Effect.map(HtmlScene.make(SocialTabNoDeps, { userId: 'me' }), (scene) =>
	scene
		.shared(I18n, englishIntl)
		.loaded('preferences', { friendPrivacy: 'everyone', sharedInstancesPrivacy: 'friends' })
		.loaded('friends', {
			userId: 'me',
			friends: [],
			blocked: [{ userId: 'troll', username: 'Troll', avatarUrl: null }],
			connection: 'online',
		}),
)

it.effect('saves who may send friend requests', () =>
	Effect.map(scene, (scene) =>
		scene
			.click(
				Locator.inside(
					HtmlLocator.role('radiogroup', { name: 'Friend requests' }),
					HtmlLocator.role('radio', { name: 'No one' }),
				),
			)
			.expectExact(SetSocialPreferences)
			.resolve(SetSocialPreferences, undefined),
	),
)

it.effect('unblocks a blocked user', () =>
	Effect.map(scene, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Unblock Troll' }))
			.expectExact(ActOnFriend)
			.resolve(ActOnFriend, { _tag: 'Acted' }),
	),
)
