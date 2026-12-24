import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Combobox } from 'effect/ui/kit'

import { englishIntl } from '../../i18n.ts'
import { AddFriendsRowEvents, AddFriendsRowNoDeps, FocusSearch } from './AddFriendsRow.ts'

const user = (id: string) => ({ id, username: id, displayName: null, avatarUrl: null })
const pick = (value: string) => ({ _tag: 'Picked', value, reason: 'item-press' }) as const

it.effect('sends requests to everyone picked, and not to one taken back', () =>
	Effect.map(HtmlScene.make(AddFriendsRowNoDeps, { large: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'online' })
			.mounted(FocusSearch)
			.expectMount(FocusInputOnClick({}))
			.childEmit(Combobox, 'search', {
				_tag: 'RequestedInputValue',
				inputValue: 'al',
				reason: 'input-change',
			})
			.loaded('people', [user('alex'), user('alice'), user('alma')])
			.childEmit(Combobox, 'search', pick('alex'))
			.childEmit(Combobox, 'search', pick('alice'))
			.childEmit(Combobox, 'search', pick('alma'))
			.click(HtmlLocator.role('button', { name: 'Remove alice' }))
			.click(HtmlLocator.role('button', { name: 'Send' }))
			.emitted(AddFriendsRowEvents.Send({ users: [user('alex'), user('alma')] })),
	),
)
