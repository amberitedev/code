import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { DownloadUpdate, RestartApp, UpdateButtonNoDeps } from './app-update.ts'

const info = {
	version: '1.0.0',
	platform: 'windows',
	osVersion: '11',
	dev: false,
	updatesEnabled: true,
} as const

const found = (metered: boolean) =>
	Effect.map(HtmlScene.make(UpdateButtonNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('info', info)
			.loaded('update', { _tag: 'Available', version: '1.1.0', size: 1024 })
			.subscription('update-checks', { _tag: 'FoundNetwork', metered }),
	)

it.effect('on a metered network an update downloads from the pill, then restarts to install', () =>
	Effect.map(found(true), (scene) =>
		scene
			.expectMount(HtmlLocator.role('button', { name: 'Update' }), AnimateWidth({}))
			.click(HtmlLocator.role('button', { name: 'Update' }))
			.expectExact(DownloadUpdate)
			.resolve(DownloadUpdate, { _tag: 'Done' })
			.loaded('update', { _tag: 'Downloading', version: '1.1.0', progress: 0.42 })
			.expect(HtmlLocator.role('button', { name: 'Downloading update 42%' }))
			.toBeDisabled()
			.loaded('update', { _tag: 'Downloaded', version: '1.1.0' })
			.click(HtmlLocator.role('button', { name: 'Reload to update' }))
			.expectExact(RestartApp)
			.expect(Locator.text('Restarting...'))
			.toExist()
			.resolve(RestartApp, Component.noop),
	),
)

it.effect('an update that downloads by itself shows once it is ready', () =>
	Effect.map(found(false), (scene) =>
		scene
			.loaded('update', { _tag: 'Downloading', version: '1.1.0', progress: 0.42 })
			.expect(HtmlLocator.role('button'))
			.toBeAbsent()
			.loaded('update', { _tag: 'Downloaded', version: '1.1.0' })
			.expectMount(AnimateWidth({}))
			.expect(HtmlLocator.role('button', { name: 'Reload to update' }))
			.toExist(),
	),
)
