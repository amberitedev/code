import type { Version } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import {
	SwitchVersion,
	SwitchVersionModal,
	SwitchVersionModalEvents,
} from './SwitchVersionModal.ts'

const version = (id: string, versionNumber: string): Version => ({
	id,
	projectId: 'sodium',
	authorId: 'a',
	name: versionNumber,
	versionNumber,
	versionType: 'release',
	status: 'listed',
	featured: false,
	datePublished: DateTime.makeUnsafe(0),
	downloads: 0,
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	dependencies: [],
	files: [],
})

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }
const props = { ...at, locked: false }

it.effect('switching a mod to another version replaces its file, then closes', () =>
	Effect.map(
		HtmlScene.make(SwitchVersionModal, {
			...props,
			target: {
				path: 'mods/sodium-2.jar',
				projectId: 'sodium',
				versionId: 'v2',
				title: 'Sodium',
				iconUrl: null,
				projectType: 'mod',
				gameVersion: '1.21.1',
				loader: 'fabric',
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('versions', { id: 'sodium' }, [version('v2', '2.0.0'), version('v1', '1.0.0')])
				.expectMount(FocusInputOnClick({}))
				.click(Locator.and(HtmlLocator.role('option'), Locator.attr('aria-selected', 'false')))
				.click(HtmlLocator.role('button', { name: 'Switch to 1.0.0' }))
				.expectExact(
					SwitchVersion.make({
						...at,
						projectPath: 'mods/sodium-2.jar',
						versionId: 'v1',
						title: 'Sodium',
					}),
				)
				.resolve(SwitchVersion, { _tag: 'Switched' })
				.emitted(SwitchVersionModalEvents.Closed()),
	),
)

it.effect('a modpack opens on its update, ready to switch to', () =>
	Effect.map(
		HtmlScene.make(SwitchVersionModal, {
			...props,
			target: {
				path: null,
				projectId: 'pack',
				versionId: 'v1',
				initialVersionId: 'v2',
				title: 'Pack',
				iconUrl: null,
				projectType: 'modpack',
				gameVersion: '1.21.1',
				loader: 'fabric',
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('versions', { id: 'pack' }, [version('v2', '2.0.0'), version('v1', '1.0.0')])
				.expectMount(FocusInputOnClick({}))
				.click(HtmlLocator.role('button', { name: 'Update to 2.0.0' }))
				.emitted(SwitchVersionModalEvents.PickedPack({ versionId: 'v2', ask: null })),
	),
)
