import type { Version } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import {
	InstallToInstanceModalEvents,
	InstallToInstanceModalNoDeps,
	RandomizeNewIcon,
} from './InstallToInstanceModal.ts'

const picking = {
	projectId: 'sodium',
	versionId: null,
	title: 'Sodium',
	iconUrl: null,
	projectType: 'mod',
}
const candidateArgs = {
	projectId: 'sodium',
	projectType: 'mod' as const,
	targets: [{ game_version: '1.21.1', loader: 'fabric' }],
}

it.effect('a link says which project it installs and who made it, and following it closes it', () =>
	Effect.map(
		HtmlScene.make(InstallToInstanceModalNoDeps, { picking, showProject: true }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expectMount(FocusInputOnClick({}))
				.keepPending('versions')
				.keepPending('gameVersions')
				.keepPending('recentIcons')
				.loaded(
					'project',
					{ id: 'sodium' },
					{
						id: 'sodium',
						projectType: 'mod',
						team: 'team',
						title: 'Sodium',
						description: '',
						body: '',
						status: 'approved',
						clientSide: 'required',
						serverSide: 'required',
						categories: [],
						additionalCategories: [],
						loaders: ['fabric'],
						gameVersions: ['1.21.1'],
						versions: ['v1'],
						downloads: 0,
						followers: 0,
						license: { id: 'MIT', name: 'MIT' },
						gallery: [],
						published: DateTime.makeUnsafe(0),
						updated: DateTime.makeUnsafe(0),
					},
				)
				.loaded('team', { id: 'team' }, [
					{
						teamId: 'team',
						user: {
							id: 'jelly',
							username: 'jellysquid3',
							role: 'developer',
							created: DateTime.makeUnsafe(0),
						},
						role: 'Owner',
						accepted: true,
						ordering: 0,
						isOwner: true,
					},
				])
				.expect(HtmlLocator.role('link', { name: 'jellysquid3' }))
				.toExist()
				.click(HtmlLocator.role('link', { name: 'Sodium' }))
				.emitted(InstallToInstanceModalEvents.Closed()),
	),
)

const version: Version = {
	id: 'v1',
	projectId: 'sodium',
	authorId: 'jelly',
	name: 'Sodium',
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
}

const candidate = {
	id: 'survival',
	name: 'Survival',
	icon_path: null,
	game_version: '1.20.1',
	loader: 'forge' as const,
	update_channel: 'release' as const,
	installed: false,
	compatible: false,
}

it.effect('with no instance ready for the project, it starts on making a new one', () =>
	Effect.map(HtmlScene.make(InstallToInstanceModalNoDeps, { picking }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(FocusInputOnClick({}))
			.keepPending('gameVersions')
			.keepPending('recentIcons')
			.loaded('versions', { id: 'sodium' }, [version])
			.loaded('candidates', candidateArgs, [candidate])
			.resolve(RandomizeNewIcon, null)
			.expectMount(FocusInputOnClick({}))
			.expect(HtmlLocator.role('tab', { name: 'New instance' }))
			.toExist()
			.expect(Locator.text('Upload'))
			.toExist(),
	),
)
