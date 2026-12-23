import type { Server } from '@amberite/contracts/core'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { ServerListing } from './ServerListing.ts'

const server = {
	serverId: 'survival',
	name: 'Survival',
	loader: 'fabric',
	loaderVersion: '0.16.0',
	gameVersion: '1.21.1',
	needsSetup: false,
	upstream: null,
	icon: null,
} as unknown as Server

it.effect('a server draws its name, game and loader', () =>
	Effect.map(HtmlScene.make(ServerListing, { coreId: 'home', coreName: 'Home', server }), (s) => {
		s.shared(I18n, englishIntl)
			.expect(Locator.text('Survival'))
			.toExist()
			.expect(Locator.text('1.21.1'))
			.toExist()
			.expect(Locator.text('0.16.0'))
			.toExist()
	}),
)
