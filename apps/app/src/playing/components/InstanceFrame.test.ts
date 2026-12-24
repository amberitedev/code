import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { UpdateModal } from '../../sharing/components/UpdateModal.ts'
import { PlayInstance } from '../commands.ts'
import { InstanceSettings } from '../openInstanceSettings.ts'
import { instance } from '../testInstance.ts'
import { GoHome, InstanceFrameNoDeps } from './InstanceFrame.ts'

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
				.loaded('instances', [])
				.loaded('instances', [instance('Survival')])
				.expectMount(TrackRows({}))
				.loaded('instances', [])
				.expectExact(GoHome)
				.resolve(GoHome, Component.noop),
	),
)

it.effect('a member plays an update the owner pushed once it is in, and not without it', () =>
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
				.loaded('instances', [
					instance('Survival', {
						sharedInstance: {
							id: 'share',
							role: 'member',
							managerId: 'friend',
							serverManagerName: null,
							serverManagerIconUrl: null,
							linkedUserId: 'me',
							status: 'updateAvailable',
							appliedVersion: 1,
							latestVersion: 2,
							restoredFromRemote: false,
						},
					}),
				])
				.loaded('processes', [])
				.loaded('launching', [])
				.loaded('update', {
					sharedInstanceId: 'share',
					currentVersion: 1,
					latestVersion: 2,
					updateAvailable: true,
					diffs: [],
				})
				.keepPending('settings')
				.expectMount(TrackRows({}))
				.click(HtmlLocator.role('button', { name: 'Play' }))
				.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: false })
				.click(HtmlLocator.role('button', { name: 'Play' }))
				.childEmit(UpdateModal, 'update', { _tag: 'Closed', updated: true })
				.expectExact(PlayInstance.make({ instanceId: 'Survival', quickPlay: { _tag: 'None' } }))
				.resolve(PlayInstance, Component.noop),
	),
)
