import type { SharedInstanceUpdatePreview } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance } from '../../playing/testInstance.ts'
import { ShareFailed } from '../share-errors.ts'
import { ApplyShareVersion, UpdateModalNoDeps } from './UpdateModal.ts'

const preview = (updateAvailable: boolean): SharedInstanceUpdatePreview => ({
	sharedInstanceId: 'share',
	currentVersion: 1,
	latestVersion: 2,
	updateAvailable,
	diffs: [],
})

const updating = Effect.map(
	HtmlScene.make(UpdateModalNoDeps, { instanceId: 'Skyblock' }),
	(scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('Skyblock'))
			.loaded('sandbox', false),
)

it.effect('an update that fails says why, and the instance is not updated', () =>
	Effect.map(updating, (scene) =>
		scene
			.loaded('preview', preview(true))
			.click(HtmlLocator.role('button', { name: 'Update' }))
			.expectExact(ApplyShareVersion.make({ instanceId: 'Skyblock', sandbox: false }))
			.fail(ApplyShareVersion, new ShareFailed({ kind: 'other', reason: 'Disk full' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { type: 'error', title: 'Something has gone wrong', text: 'Disk full' },
				}),
			)
			.emitted({ _tag: 'Closed', updated: false }),
	),
)

it.effect('leaves out files that only might have changed', () =>
	Effect.map(updating, (scene) => {
		const updated = {
			type: 'updated' as const,
			projectName: null,
			currentVersionName: null,
			newVersionName: null,
		}
		scene
			.loaded('preview', {
				...preview(true),
				diffs: [
					{ ...updated, projectId: 'sodium', fileName: 'sodium.jar' },
					{ ...updated, projectId: null, fileName: 'custom.jar' },
				],
			})
			.expect(Locator.text('1 updated'))
			.toExist()
	}),
)

it.effect('an instance that is up to date by now goes on without asking', () =>
	Effect.map(updating, (scene) =>
		scene.loaded('preview', preview(false)).emitted({ _tag: 'Closed', updated: true }),
	),
)
