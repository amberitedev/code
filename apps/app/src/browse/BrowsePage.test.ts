import type { SearchHit } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import {
	ModpackAlreadyInstalledModal,
	ModpackAlreadyInstalledModalEvents,
} from '../content/components/ModpackAlreadyInstalledModal.ts'
import { InstallModpack } from '../content/install.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { BrowsePage } from './BrowsePage.ts'

const pack: SearchHit = {
	projectId: 'pack',
	projectTypes: ['modpack'],
	title: 'Pack',
	description: '',
	author: 'someone',
	categories: ['fabric'],
	displayCategories: [],
	loaders: ['mrpack'],
	versionId: 'v1',
	downloads: 0,
	follows: 0,
	dateCreated: '',
	dateModified: '',
}

const install = HtmlLocator.role('button', { name: 'Install' })
const args = { projectId: 'pack', versionId: 'v1', title: 'Pack', iconUrl: null }
const found = { instanceId: 'local:survival', name: 'Survival' }

it.effect('a modpack this machine has asks before it becomes a second instance', () =>
	Effect.map(HtmlScene.make(BrowsePage, { projectType: 'modpack' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
			.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden', y: 'scroll' } } }))
			.expectMount(
				OverlayScrollbarsMount({
					options: { overflow: { x: 'hidden', y: 'scroll' } },
					self: true,
					fade: true,
				}),
			)
			.expectMount(FocusInputOnClick({}))
			.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
			.loaded('instances', [])
			.loaded('pings', {})
			.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
			.click(install)
			.expectExact(InstallModpack.make({ ...args, duplicate: false }))
			.resolve(InstallModpack, { _tag: 'AlreadyInstalled', ...args, ...found })
			.childEmit(
				ModpackAlreadyInstalledModal,
				'duplicate',
				ModpackAlreadyInstalledModalEvents.Duplicate(),
			)
			.expectExact(InstallModpack.make({ ...args, duplicate: true }))
			.resolve(InstallModpack, { _tag: 'Installed', projectId: 'pack' })
			.childEmit(
				ModpackAlreadyInstalledModal,
				'duplicate',
				ModpackAlreadyInstalledModalEvents.Closed(),
			),
	),
)
