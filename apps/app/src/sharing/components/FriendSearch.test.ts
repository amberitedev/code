import type { Friend } from '@amberite/contracts/desktop'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Combobox } from 'effect/ui/kit'

import { englishIntl } from '../../i18n.ts'
import { FriendSearchEvents, FriendSearchNoDeps } from './FriendSearch.ts'

const alma: Friend = {
	userId: 'alma',
	username: 'alma',
	displayName: null,
	avatarUrl: null,
	accepted: true,
	incoming: false,
	created: '2026-01-01T00:00:00Z',
	presence: null,
}
const alex = { id: 'alex', username: 'alex', displayName: null, avatarUrl: null }
const typed = {
	_tag: 'RequestedInputValue',
	inputValue: 'al',
	reason: 'input-change',
} as const
const pick = (value: string) => ({ _tag: 'Picked', value, reason: 'item-press' }) as const

it.effect('opens a friend it finds, and offers to add anyone else by that name', () =>
	Effect.map(HtmlScene.make(FriendSearchNoDeps, { id: 'search' }), (scene) => {
		scene
			.shared(I18n, englishIntl)
			.loaded('friends', { userId: 'me', friends: [alma], blocked: [], connection: 'online' })
			.expectMount(FocusInputOnClick({}))
			.childEmit(Combobox, 'search', typed)
			.loaded('people', [alex, { ...alex, id: 'alma', username: 'alma' }])
			.childEmit(Combobox, 'search', pick('alma'))
			.emitted(FriendSearchEvents.OpenFriend({ userId: 'alma' }))
			.childEmit(Combobox, 'search', typed)
			.childEmit(Combobox, 'search', pick('alex'))
			.emitted(FriendSearchEvents.AddPerson({ user: alex }))
	}),
)
