import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { Console, SendServerCommand } from './Console.ts'

const target = { coreId: 'core', serverId: 'survival' }
const log = HtmlLocator.role('log')

const scene = (running: boolean, steps: (scene: HtmlScene.Steps<typeof Console>) => void) =>
	Effect.map(HtmlScene.make(Console, { ...target, running }), (scene) =>
		steps(scene.shared(I18n, englishIntl).expectMount(FocusInputOnClick({}))),
	)

it.effect('shows the live log, and sends a command to a running server', () =>
	scene(true, (s) =>
		s
			.loaded('lines', ['[Server] Done (3.2s)!'])
			.expect(log)
			.toHaveText('[Server] Done (3.2s)!')
			.type(HtmlLocator.placeholder('Send a command'), ' say hi ')
			.click(HtmlLocator.role('button', { name: 'Send' }))
			.expectExact(SendServerCommand.make({ ...target, command: 'say hi' }))
			.resolve(SendServerCommand, { _tag: 'SentCommand' })
			.expect(HtmlLocator.placeholder('Send a command'))
			.toHaveValue(''),
	),
)

it.effect('takes no command while the server is stopped', () =>
	scene(false, (s) =>
		s
			.loaded('lines', [])
			.expect(log)
			.toHaveText('Nothing logged yet.')
			.expect(HtmlLocator.placeholder('Start the server to send commands'))
			.toBeDisabled(),
	),
)
