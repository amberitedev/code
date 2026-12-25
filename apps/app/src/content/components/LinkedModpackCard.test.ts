import type { LinkedModpackInfo } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { ConfirmInstallation } from '../../installation/ConfirmInstallation.ts'
import { InstallModpackOver } from '../../installation/modpack.ts'
import { LinkedModpackCard } from './LinkedModpackCard.ts'
import { SwitchVersionModal } from './SwitchVersionModal.ts'

const linked: LinkedModpackInfo = {
	project: {
		id: 'pack',
		projectType: 'modpack',
		team: 'team',
		title: 'Pack',
		description: '',
		body: '',
		status: 'approved',
		clientSide: 'required',
		serverSide: 'required',
		categories: [],
		additionalCategories: [],
		loaders: ['fabric'],
		gameVersions: ['1.21.1'],
		versions: ['v1', 'v2'],
		downloads: 0,
		followers: 0,
		license: { id: 'MIT', name: 'MIT' },
		gallery: [],
		published: DateTime.makeUnsafe(0),
		updated: DateTime.makeUnsafe(0),
	},
	version: {
		id: 'v1',
		projectId: 'pack',
		authorId: 'a',
		name: '1.0.0',
		versionNumber: '1.0.0',
		versionType: 'release',
		status: 'listed',
		featured: false,
		datePublished: DateTime.makeUnsafe(0),
		downloads: 0,
		loaders: ['fabric'],
		gameVersions: ['1.21.1'],
		dependencies: [],
		files: [],
	},
	owner: null,
	has_update: false,
	update_version_id: null,
	update_version: null,
}

const switchVersion = HtmlLocator.role('button', { name: 'Switch version' })

it.effect('an up to date modpack can switch version, which asks before it installs', () =>
	Effect.map(
		HtmlScene.make(LinkedModpackCard, {
			where: { _tag: 'Local' },
			instanceId: 'survival',
			name: 'Survival',
			linked,
			packName: null,
			iconPath: null,
			updating: false,
			canSwitch: true,
			gameVersion: '1.21.1',
			loader: 'fabric',
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [])
				.loaded('settings', clientSettings)
				.click(switchVersion)
				.childEmit(SwitchVersionModal, 'versions', {
					_tag: 'PickedPack',
					versionId: 'v0',
					ask: 'downgrade',
				})
				.expectNone()
				.childEmit(ConfirmInstallation, 'confirm', { _tag: 'Confirmed', action: 'downgrade' })
				.expectExact(
					InstallModpackOver.make({
						where: { _tag: 'Local' },
						instanceId: 'survival',
						location: {
							_tag: 'FromVersionId',
							projectId: 'pack',
							versionId: 'v0',
							title: 'Pack',
							iconUrl: null,
						},
						reset: false,
					}),
				)
				.resolve(InstallModpackOver, Component.noop),
	),
)

it.effect('an uploaded modpack shows its name and what it brings, with no version to switch', () =>
	Effect.map(
		HtmlScene.make(LinkedModpackCard, {
			where: { _tag: 'Local' },
			instanceId: 'survival',
			name: 'Survival',
			linked: null,
			packName: 'My own pack',
			iconPath: null,
			updating: false,
			canSwitch: false,
			gameVersion: '1.21.1',
			loader: 'fabric',
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [])
				.loaded('settings', clientSettings)
				.expect(Locator.text('My own pack'))
				.toExist()
				.expect(switchVersion)
				.toBeAbsent(),
	),
)
