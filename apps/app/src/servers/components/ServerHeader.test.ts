import type { Server } from '@amberite/contracts/core'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { ServerHeader, SetServerPower } from './ServerHeader.ts'

const testServer = (fields: Partial<Server> = {}) => onCore('survival', fields).server
const target = { coreId: 'core', serverId: 'survival' }

const props = (server: Server, state: { live?: boolean; busy?: string } = {}) => ({
	coreId: 'core',
	coreName: 'Home',
	server,
	live: state.live ?? true,
	busy: state.busy ?? null,
})

const scene = (
	start: ReturnType<typeof props>,
	steps: (scene: HtmlScene.Steps<typeof ServerHeader>) => void,
) =>
	Effect.map(HtmlScene.make(ServerHeader, start), (scene) =>
		steps(scene.shared(I18n, englishIntl).expectMount(TrackRows({}))),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('starts a stopped server, and offers Stop once it runs', () =>
	scene(props(testServer()), (s) =>
		s
			.expect(button('Stop'))
			.toBeAbsent()
			.click(button('Start'))
			.expectExact(SetServerPower.make({ ...target, action: 'start' }))
			.expect(button('Starting server...'))
			.toBeDisabled()
			.resolve(SetServerPower, { _tag: 'ChangedPower' })
			.props(props(testServer({ power: 'running' })))
			.expect(button('Stop'))
			.toExist()
			.expect(button('Start'))
			.toBeAbsent(),
	),
)

it.effect('lets a server that is still starting be stopped but not restarted', () =>
	scene(props(testServer({ power: 'starting' })), (s) =>
		s
			.expect(button('Restart'))
			.toBeDisabled()
			.click(button('Stop'))
			.expectExact(SetServerPower.make({ ...target, action: 'stop' }))
			.resolve(SetServerPower, { _tag: 'FailedPower', action: 'stop', message: 'It is busy.' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Failed to stop server', text: 'It is busy.', type: 'error' },
				}),
			),
	),
)

it.effect('a server can be killed while its restart hangs', () =>
	scene(props(testServer({ power: 'running' })), (s) =>
		s
			.click(button('Restart'))
			.expectExact(SetServerPower.make({ ...target, action: 'restart' }))
			.props(props(testServer({ power: 'stopping' })))
			.expect(button('Stopping'))
			.toBeDisabled()
			.expect(button('Force stop options'))
			.toBeDisabled(false)
			.resolve(SetServerPower, { _tag: 'ChangedPower' }),
	),
)

it.effect('says that the server crashed', () =>
	scene(props(testServer({ power: 'crashed' })), (s) =>
		s
			.expect(Locator.text('Crashed'))
			.toExist()
			.props(props(testServer({ power: 'running' })))
			.expect(Locator.text('Crashed'))
			.toBeAbsent(),
	),
)

it.effect('holds power while its Core is not reached or a backup runs', () =>
	scene(props(testServer(), { live: false }), (s) =>
		s
			.expect(button('Start'))
			.toBeDisabled()
			.props(props(testServer(), { busy: 'Backup creation in progress' }))
			.expect(button('Start'))
			.toBeDisabled()
			.props(props(testServer()))
			.expect(button('Start'))
			.toBeDisabled(false),
	),
)
