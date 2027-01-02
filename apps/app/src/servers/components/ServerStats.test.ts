import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { DEFAULT_PREFERENCES } from '../preferences.ts'
import { MeasureStorage } from '../storage.ts'
import { ServerStats } from './ServerStats.ts'

const survival = (power: 'stopped' | 'starting' | 'running') => ({
	coreId: 'home',
	server: onCore('survival', { power }).server,
})

it.effect('measures the storage again once a server runs, not while it starts', () =>
	Effect.map(HtmlScene.make(ServerStats, survival('stopped')), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('preferences', DEFAULT_PREFERENCES)
			.loaded('storage', 250)
			.props(survival('starting'))
			.subscription('sample', { _tag: 'Sampled' })
			.props(survival('running'))
			.subscription('sample', { _tag: 'Sampled' })
			.expectExact(MeasureStorage.make({ coreId: 'home', serverId: 'survival' }))
			.resolve(MeasureStorage, Component.noop)
			.subscription('sample', { _tag: 'Sampled' }),
	),
)
