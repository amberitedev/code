import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { NewModal, NewModalEvents } from '@amberite/ui/components/modal/NewModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../i18n.ts'
import {
	InstallToInstanceModalEvents,
	InstallToInstanceModalNoDeps,
} from './InstallToInstanceModal.ts'

it.effect('a link says which project it installs and who made it', () =>
	Effect.map(
		HtmlScene.make(InstallToInstanceModalNoDeps, {
			picking: {
				projectId: 'sodium',
				versionId: null,
				title: 'Sodium',
				iconUrl: null,
				projectType: 'mod',
				targets: [],
			},
			showProject: true,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expectMount(FocusInputOnClick({}))
				.keepPending('candidates')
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
				// It keeps showing the project until it has finished hiding.
				.click(HtmlLocator.role('link', { name: 'Sodium' }))
				.childEmit(NewModal, '', NewModalEvents.AfterHide())
				.emitted(InstallToInstanceModalEvents.Closed()),
	),
)
