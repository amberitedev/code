import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Tabs } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { ActOnFriend } from '../sharing/components/FriendsList.ts'
import { SetSocialPreferences, SocialTabNoDeps } from './SocialTab.ts'

const scene = Effect.map(HtmlScene.make(SocialTabNoDeps, { userId: 'me' }), (scene) =>
	scene
		.shared(I18n, englishIntl)
		.loaded('preferences', {
			friendPrivacy: 'everyone',
			sharedInstancesPrivacy: 'friends',
			activityPrivacy: 'friends',
		})
		.loaded('friends', {
			userId: 'me',
			friends: [],
			blocked: [{ userId: 'troll', username: 'Troll', displayName: null, avatarUrl: null }],
			connection: 'online',
		}),
)

const hidden = Locator.inside(
	HtmlLocator.role('tablist', { name: 'Activity status' }),
	HtmlLocator.role('tab', { name: 'No one' }),
)

it.effect('saves who sees the activity, and shows it at once', () =>
	Effect.map(scene, (scene) =>
		scene
			.childEmit(Tabs, 'Activity status', {
				_tag: 'Selected',
				value: 'none',
				activationDirection: 'right',
			})
			.expectExact(SetSocialPreferences)
			.expect(hidden)
			.toHaveAttribute('aria-selected', 'true')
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

it.effect('a blocked user shows its username under the name it chose', () =>
	Effect.map(scene, (scene) =>
		scene
			.loaded('friends', {
				userId: 'me',
				friends: [],
				blocked: [{ userId: 'troll', username: 'Troll', displayName: 'Nice', avatarUrl: null }],
				connection: 'online',
			})
			.expect(Locator.text('Nice'))
			.toExist()
			.expect(Locator.text('Troll'))
			.toExist(),
	),
)

it.effect('an offline friends list does not claim nobody is blocked', () =>
	Effect.map(scene, (scene) =>
		scene
			.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'offline' })
			.expect(Locator.text('Blocked users could not be loaded.'))
			.toExist(),
	),
)
