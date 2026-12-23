import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { CommandInput, SendServerCommand } from './CommandInput.ts'

const target = { coreId: 'core', serverId: 'survival' }

it.effect('sends what was typed to a running server, and clears the line', () =>
	Effect.map(HtmlScene.make(CommandInput, { ...target, running: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(FocusInputOnClick({}))
			.type(HtmlLocator.placeholder('Send a command'), ' say hi ')
			.submit(Locator.tag('form'))
			.expectExact(SendServerCommand.make({ ...target, command: 'say hi' }))
			.resolve(SendServerCommand, { _tag: 'SentCommand' })
			.expect(HtmlLocator.placeholder('Send a command'))
			.toHaveValue(''),
	),
)
