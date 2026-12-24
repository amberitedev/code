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
	displayName: null,
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T00:00:00Z',
	role: 'developer',
	allowFriendRequests: null,
} as const

const account = {
	_tag: 'Known',
	user: me,
	minecraftAccounts: [],
	preferences: {},
	cores: [],
	shares: [],
} as const

const scene = Effect.map(HtmlScene.make(ProfileTabNoDeps, { userId: 'me' }), (scene) =>
	scene.shared(I18n, englishIntl).loaded('account', account).expectMount(FocusInputOnClick({})),
)

it.effect('saves a display name as it is typed', () =>
	Effect.map(scene, (scene) =>
		scene
			.type(HtmlLocator.role('textbox', { name: 'Display name' }), 'Alex the Builder')
			.expectExact(SaveProfile.make({ userId: 'me', displayName: 'Alex the Builder', bio: null }))
			.resolve(SaveProfile, { _tag: 'Saved', displayName: 'Alex the Builder', bio: null }),
	),
)

it.effect('keeps a display name the backend would refuse as a draft', () =>
	Effect.map(scene, (scene) =>
		scene.type(HtmlLocator.role('textbox', { name: 'Display name' }), 'a'.repeat(33)).expectNone(),
	),
)
