import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { CommandInput, SendServerCommand } from './CommandInput.ts'

const target = { coreId: 'core', serverId: 'survival' }

it.effect('sends what was typed to a running server, and clears the line', () =>
	Effect.map(HtmlScene.make(CommandInput, { ...target, running: true, connected: true }), (scene) =>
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

it.effect('puts a command that failed back in the line', () =>
	Effect.map(HtmlScene.make(CommandInput, { ...target, running: true, connected: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(FocusInputOnClick({}))
			.type(HtmlLocator.placeholder('Send a command'), 'say hi')
			.submit(Locator.tag('form'))
			.resolve(SendServerCommand, {
				_tag: 'FailedCommand',
				command: 'say hi',
				message: 'The Core is offline.',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Could not send the command',
						text: 'The Core is offline.',
						type: 'error',
					},
				}),
			)
			.expect(HtmlLocator.placeholder('Send a command'))
			.toHaveValue('say hi'),
	),
)
