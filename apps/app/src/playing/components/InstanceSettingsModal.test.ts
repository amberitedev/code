import type { InstanceUpdate } from '@amberite/contracts/engine'
import type { SharedSettings } from '@amberite/contracts/settings'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { TabbedModal } from '@amberite/ui/components/modal/TabbedModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { EditInstance } from '../commands.ts'
import { instance } from '../testInstance.ts'
import { InstanceSettingsModalNoDeps } from './InstanceSettingsModal.ts'

const shared: SharedSettings = {
	memory: { maximum: 2048 },
	jvmArgs: [],
	envVars: [],
	hooks: { preLaunch: null, wrapper: null, postExit: null },
}

const windowed = instance('Survival', {
	forceFullscreen: true,
	gameResolution: { width: 1280, height: 720 },
})

const sizeField = (id: 'width' | 'height') =>
	Locator.make(`the ${id} field`, (root) =>
		Locator.all(root, Locator.className('self-stretch')).filter(
			(node) => Locator.query(node, Locator.attr('id', id)) !== undefined,
		),
	)

const settings = (shown = instance('Survival')) =>
	Effect.map(
		HtmlScene.make(InstanceSettingsModalNoDeps, {
			open: true,
			instance: shown,
			section: 'window',
			deleting: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('client', clientSettings)
				.loaded('shared', shared)
				.loaded('recommendedJava', 21)
				.loaded('javaVersions', [])
				.expectMount(sizeField('width'), FocusInputOnClick({}))
				.expectMount(sizeField('height'), FocusInputOnClick({})),
	)

const edited = (update: InstanceUpdate) => EditInstance.make({ instanceId: 'Survival', update })

it.effect('Customize saves every value of the section in one edit', () =>
	Effect.map(settings(), (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Customize' }))
			.expectExact(
				edited({
					forceFullscreen: clientSettings.forceFullscreen,
					gameResolution: clientSettings.gameResolution,
				}),
			)
			.resolve(EditInstance, Component.noop),
	),
)

it.effect('Customize after a reset brings back the values the section had', () =>
	Effect.map(settings(windowed), (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Reset to app defaults' }))
			.expectExact(edited({ forceFullscreen: null, gameResolution: null }))
			.resolve(EditInstance, Component.noop)
			.props((props) => ({ ...props, instance: instance('Survival') }))
			.click(HtmlLocator.role('button', { name: 'Customize' }))
			.expectExact(edited({ forceFullscreen: true, gameResolution: { width: 1280, height: 720 } }))
			.resolve(EditInstance, Component.noop),
	),
)

it.effect('closing saves text still being typed', () =>
	Effect.map(
		settings(instance('Survival', { gameResolution: { width: 1280, height: 720 } })),
		(scene) =>
			scene
				.type(HtmlLocator.role('spinbutton', { name: 'Width' }), '1920')
				.childEmit(TabbedModal, { _tag: 'Hide' })
				.expectExact(edited({ gameResolution: { width: 1920, height: 720 } }))
				.emitted({ _tag: 'Closed' })
				.resolve(EditInstance, Component.noop),
	),
)
