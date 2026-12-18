import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Checkbox } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { PublishModalNoDeps, PublishShare } from './PublishModal.ts'

const file = (path: string, shared: boolean, blocked = false) => ({
	path,
	size: 1,
	shared,
	blocked,
})

it.effect('pushes the files the owner ticked and drops the ones they unticked', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: 'home' }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('preview', {
					sharedInstanceId: 'share',
					latestVersion: 2,
					diffs: [],
					files: [
						file('options.txt', true),
						file('servers.dat', false),
						file('saves/world', false, true),
					],
				})
				.childEmit(Checkbox, 'servers.dat', { _tag: 'Toggled', checked: true })
				.childEmit(Checkbox, 'options.txt', { _tag: 'Toggled', checked: false })
				.click(HtmlLocator.role('button', { name: 'Push update' }))
				.expectExact(
					PublishShare.make({
						instanceId: 'mine',
						filePaths: ['servers.dat'],
						removedPaths: ['options.txt'],
						serverCoreId: 'home',
					}),
				)
				.resolve(PublishShare, { _tag: 'Pushed', sharedInstanceId: 'share' })
				.emitted({ _tag: 'Closed', pushed: 'share' }),
	),
)

it.effect('cannot push when nothing changed until a file is toggled', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: null }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('preview', {
					sharedInstanceId: 'share',
					latestVersion: 2,
					diffs: [],
					files: [file('options.txt', true), file('saves/world', false, true)],
				})
				.expect(HtmlLocator.role('button', { name: 'Push update' }))
				.toBeDisabled()
				.childEmit(Checkbox, 'options.txt', { _tag: 'Toggled', checked: false })
				.expect(HtmlLocator.role('button', { name: 'Push update' }))
				.toBeDisabled(false),
	),
)
