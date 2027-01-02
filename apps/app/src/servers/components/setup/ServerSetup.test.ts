import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../../i18n.ts'
import { ServerSetup } from './ServerSetup.ts'

const project = {
	projectId: 'p',
	versionId: null,
	title: 'Project',
	iconUrl: null,
	projectType: 'mod',
	loaders: ['fabric' as const],
	gameVersions: ['1.21.1'],
}

const openWith = (
	picked: typeof project | (Omit<typeof project, 'versionId'> & { versionId: string }),
) =>
	Effect.map(
		HtmlScene.make(ServerSetup, {
			open: true,
			reset: null,
			initial: null,
			instance: null,
			project: picked,
			running: false,
		}),
		(scene) =>
			scene.shared(I18n, englishIntl).keepPending('gameVersions').keepPending('loaderGameVersions'),
	)

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('a modpack picked in Browse opens on the last step, and Back closes', () =>
	Effect.map(openWith({ ...project, projectType: 'modpack', versionId: 'v1' }), (scene) =>
		scene
			.expectMount(FocusInputOnClick({}))
			.expect(button('Setup server'))
			.toExist()
			.click(button('Back'))
			.emitted({ _tag: 'Closed' }),
	),
)

it.effect('a mod picked in Browse asks for a loader first, and Back closes', () =>
	Effect.map(openWith(project), (scene) =>
		scene.expect(button('Continue')).toExist().click(button('Back')).emitted({ _tag: 'Closed' }),
	),
)

it.effect('says why there is no version to pick when the list did not load', () => {
	const why =
		'Could not load the Minecraft versions. Amberite keeps trying. If this stays, check your connection.'
	return Effect.map(
		HtmlScene.make(ServerSetup, {
			open: true,
			reset: null,
			initial: null,
			instance: null,
			project,
			running: false,
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.keepPending('loaderGameVersions')
				.loadFailed('gameVersions', why)
				.expect(HtmlLocator.role('alert'))
				.toHaveText(why),
	)
})
