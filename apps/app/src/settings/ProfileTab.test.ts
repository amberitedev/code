import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../i18n.ts'
import { ProfileTabNoDeps, SaveProfile } from './ProfileTab.ts'

const me = {
	id: 'me',
	username: 'steve',
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T00:00:00Z',
	role: 'developer',
	email: null,
	emailVerified: null,
	hasPassword: null,
	hasTotp: null,
	allowFriendRequests: null,
} as const

const account = { _tag: 'Known', user: me, preferences: {}, cores: [], shares: [] } as const

const scene = Effect.map(HtmlScene.make(ProfileTabNoDeps, { userId: 'me' }), (scene) =>
	scene.shared(I18n, englishIntl).loaded('account', account).expectMount(FocusInputOnClick({})),
)

it.effect('saves a valid username as it is typed', () =>
	Effect.map(scene, (scene) =>
		scene
			.type(HtmlLocator.role('textbox', { name: 'Username' }), 'alex')
			.expectExact(SaveProfile.make({ userId: 'me', username: 'alex', bio: null }))
			.resolve(SaveProfile, { _tag: 'Saved', username: 'alex', bio: null }),
	),
)

it.effect('keeps a username Modrinth would refuse as a draft', () =>
	Effect.map(scene, (scene) =>
		scene.type(HtmlLocator.role('textbox', { name: 'Username' }), 'no spaces').expectNone(),
	),
)
