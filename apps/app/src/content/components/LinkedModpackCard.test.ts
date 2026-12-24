import type { LinkedModpackInfo } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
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
			updating: false,
			canSwitch: true,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [])
				.click(switchVersion)
				.childEmit(SwitchVersionModal, 'versions', {
					_tag: 'PickedPack',
					versionId: 'v0',
					older: true,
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

it.effect('a modpack on a Core cannot switch version from the App, and says why', () =>
	Effect.map(
		HtmlScene.make(LinkedModpackCard, {
			where: { _tag: 'Core', coreId: 'home', name: 'Home' },
			instanceId: 'smp',
			name: 'SMP',
			linked,
			updating: false,
			canSwitch: true,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [])
				.expect(switchVersion)
				.toBeDisabled()
				.expect(switchVersion)
				.toHaveAttribute('title', "Update this server's modpack from the Core's own computer."),
	),
)
