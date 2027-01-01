import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Popover } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { DismissCrash, StopInstance } from '../commands.ts'
import { InstanceTrayNoDeps } from './InstanceTray.ts'

const scene = (steps: (scene: HtmlScene.Steps<typeof InstanceTrayNoDeps>) => void) =>
	Effect.map(HtmlScene.make(InstanceTrayNoDeps, {}), (scene) =>
		steps(scene.shared(I18n, englishIntl)),
	)

const running = (stop: 'ask' | 'asked' | 'force') => [
	{
		processId: 'p1',
		instanceId: 'local:survival',
		instancePath: 'survival',
		instanceName: 'Survival',
		startTime: DateTime.makeUnsafe('2026-01-01T11:00:00Z'),
		stop,
	},
]

it.effect('says when no instance is running', () =>
	scene((s) =>
		s
			.loaded('processes', [])
			.loaded('crashes', [])
			.expect(Locator.text('No instances running'))
			.toExist(),
	),
)

it.effect('shows the newest game and stops it, then a crash made primary and dismisses it', () =>
	scene((s) =>
		s
			.loaded('processes', running('ask'))
			.loaded('crashes', [
				{
					instanceId: 'local:creative',
					instanceName: 'Creative',
					at: DateTime.makeUnsafe('2026-01-01T10:00:00Z'),
				},
			])
			.expect(HtmlLocator.role('link', { name: 'Survival' }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Stop' }))
			.expectExact(StopInstance)
			.resolve(StopInstance, Component.noop)
			.childEmit(Popover, 'more', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.click(HtmlLocator.role('button', { name: 'CreativeCrashed' }))
			.expect(HtmlLocator.role('link', { name: 'Creative' }))
			.toExist()
			.childEmit(Popover, 'more', { _tag: 'RequestedClose', reason: 'outside-press' })
			.click(HtmlLocator.role('button', { name: 'Dismiss' }))
			.expectExact(DismissCrash)
			.resolve(DismissCrash, Component.noop),
	),
)

it.effect('waits for a game that was asked to stop, and only then can end it by force', () =>
	scene((s) =>
		s
			.loaded('crashes', [])
			.loaded('processes', running('asked'))
			.expect(HtmlLocator.role('button', { name: 'Stopping...' }))
			.toBeDisabled()
			.loaded('processes', running('force'))
			.click(HtmlLocator.role('button', { name: 'Force stop' }))
			.expectExact(StopInstance.make({ instanceId: 'local:survival', force: true }))
			.resolve(StopInstance, Component.noop),
	),
)
