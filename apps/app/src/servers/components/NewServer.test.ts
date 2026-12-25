import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Router } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { CreateServer } from '../setUpServer.ts'
import { NewServer } from './NewServer.ts'
import { ServerSetup } from './setup/ServerSetup.ts'

it.effect('going to Browse makes an empty server first, for Browse to install onto', () =>
	Effect.map(
		HtmlScene.make(NewServer, {
			open: true,
			cores: [{ id: 'core', name: 'Home', address: 'home' }],
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.childEmit(ServerSetup, 'setup', { _tag: 'Browse' })
				.expectExact(
					CreateServer.make({
						coreId: 'core',
						coreName: 'Home',
						name: 'New server',
						acceptEula: false,
						plan: null,
						world: {},
					}),
				)
				.resolve(CreateServer, { _tag: 'Created', serverId: 'new' })
				.emitted({ _tag: 'Hide' })
				.resolve(Router.Push, 'navigated'),
	),
)
