import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Checkbox } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { OpenedSettings, Settings } from '../../shell/open-settings.ts'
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
				.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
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
				.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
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

it.effect('warns before a push goes over the account storage, and links there once refused', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: null }),
		(scene) => {
			const warning = Locator.text('This push may need more than your 3 GiB', { exact: false })
			const refusal = 'This push needs more than your 3 GB of shared storage.'
			scene
				.shared(I18n, englishIntl)
				.loaded('storage', { used: ALLOWANCE_BYTES - 1, allowance: ALLOWANCE_BYTES, shares: [] })
				.loaded('preview', {
					sharedInstanceId: 'share',
					latestVersion: 2,
					diffs: [],
					files: [{ ...file('world.zip', false), size: 1024 }],
				})
				.expect(warning)
				.toBeAbsent()
				.childEmit(Checkbox, 'world.zip', { _tag: 'Toggled', checked: true })
				.expect(warning)
				.toExist()
				.childEmit(Checkbox, 'world.zip', { _tag: 'Toggled', checked: false })
				.childEmit(Checkbox, 'world.zip', { _tag: 'Toggled', checked: true })
				.click(HtmlLocator.role('button', { name: 'Push update' }))
				.resolve(PublishShare, { _tag: 'FailedPush', reason: refusal, limit: true })
				.expect(Locator.text(refusal))
				.toExist()
				.expect(warning)
				.toBeAbsent()
				.click(
					HtmlLocator.role('button', { name: 'Open Settings > Sharing' }).pipe(
						Locator.inside(HtmlLocator.role('alert')),
					),
				)
				.sent(Settings, OpenedSettings({ tab: 'sharing' }))
				.emitted({ _tag: 'Closed', pushed: null })
		},
	),
)
