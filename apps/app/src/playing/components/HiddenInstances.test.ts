import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Menu, MenuEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { SetInstanceHidden } from '../commands.ts'
import { instance } from '../testInstance.ts'
import { HiddenInstancesSettingsNoDeps } from './HiddenInstances.ts'

it.effect('lists only the hidden instances, and shows one in the library again', () =>
	Effect.map(HtmlScene.make(HiddenInstancesSettingsNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instances', [instance('Survival'), instance('Hidden'), instance('Old')])
			.loaded('hidden', ['Hidden', 'Old'])
			.expect(HtmlLocator.role('button', { name: 'Open Hidden' }))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'Open Old' }))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'Open Survival' }))
			.toBeAbsent()
			.childEmit(
				Menu,
				'more:Hidden',
				MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: null }),
			)
			.childEmit(Menu, 'more:Hidden', MenuEvents.Picked({ value: 'show' }))
			.expectExact(SetInstanceHidden)
			.resolve(SetInstanceHidden, Component.noop),
	),
)
