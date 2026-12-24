import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { DismissCrash } from '../commands.ts'
import { InstanceSettings } from '../openInstanceSettings.ts'
import { instance } from '../testInstance.ts'
import { GoHome, InstanceFrameNoDeps } from './InstanceFrame.ts'

const crash = { instanceId: 'Survival', instanceName: 'Survival', at: DateTime.makeUnsafe(0) }

const scene = (steps: (scene: HtmlScene.Steps<typeof InstanceFrameNoDeps>) => void) =>
	Effect.map(
		HtmlScene.make(InstanceFrameNoDeps, {
			instanceId: 'Survival',
			tab: 'content',
			path: '/instance/Survival',
		}),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.shared(InstanceSettings, { open: false, section: 'general', run: 0 })
					.loaded('instances', [instance('Survival')])
					.loaded('processes', [])
					.loaded('launching', [])
					.keepPending('settings')
					.expectMount(TrackRows({})),
			),
	)

it.effect('tells the user the game crashed, until they dismiss it', () =>
	scene((s) =>
		s
			.loaded('crashes', [crash])
			.expect(Locator.text('Minecraft crashed'))
			.toExist()
			.expect(HtmlLocator.role('link', { name: 'View logs' }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Dismiss' }))
			.expectExact(DismissCrash)
			.resolve(DismissCrash, Component.noop),
	),
)

it.effect('says nothing of a crash of another instance', () =>
	scene((s) =>
		s
			.loaded('crashes', [{ ...crash, instanceId: 'Creative' }])
			.expect(Locator.text('Minecraft crashed'))
			.toBeAbsent(),
	),
)

// A new instance opens before the list has it, so only a listed instance going away is a delete.
it.effect('waits for a new instance to be listed, and goes home once it is deleted', () =>
	Effect.map(
		HtmlScene.make(InstanceFrameNoDeps, {
			instanceId: 'Survival',
			tab: 'content',
			path: '/instance/Survival',
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.shared(InstanceSettings, { open: false, section: 'general', run: 0 })
				.loaded('processes', [])
				.loaded('launching', [])
				.keepPending('settings')
				.loaded('crashes', [])
				.loaded('instances', [])
				.loaded('instances', [instance('Survival')])
				.expectMount(TrackRows({}))
				.loaded('instances', [])
				.expectExact(GoHome)
				.resolve(GoHome, Component.noop),
	),
)
