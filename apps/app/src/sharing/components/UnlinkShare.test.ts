import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { InlineBackup } from '../../installation/InlineBackup.ts'
import { instance } from '../../playing/testInstance.ts'
import { ShareAction } from './ShareAction.ts'
import { UnlinkShareNoDeps } from './UnlinkShare.ts'

const shared = (role: 'owner' | 'member') =>
	instance('Skyblock', {
		sharedInstance: {
			id: 'share',
			role,
			managerId: null,
			serverManagerName: null,
			serverManagerIconUrl: null,
			linkedUserId: null,
			status: 'upToDate',
			appliedVersion: 1,
			latestVersion: 1,
			restoredFromRemote: false,
		},
	})

// The window is drawn while it is closed too, so its own button is there from the start.
const unlinkButtons = HtmlLocator.role('button', { name: 'Unlink shared instance' })
const openButton = Locator.make('the first', (root) => unlinkButtons.all(root).slice(0, 1))
const confirmButton = Locator.make('the last', (root) => unlinkButtons.all(root).slice(-1))
const section = Locator.text('Linked shared instance')

it.effect('a member unlinks once they confirm, and not while a backup is made', () =>
	Effect.map(
		HtmlScene.make(UnlinkShareNoDeps, { instance: shared('member'), busy: false }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expect(section)
				.toExist()
				.click(openButton)
				.childEmit(InlineBackup, 'backup:1', { _tag: 'Busy', busy: true })
				.expect(confirmButton)
				.toBeDisabled()
				.childEmit(InlineBackup, 'backup:1', { _tag: 'Busy', busy: false })
				.click(confirmButton)
				.expectExact(ShareAction.make({ instanceId: 'Skyblock', change: { _tag: 'Unlink' } }))
				.resolve(ShareAction, Component.noop),
	),
)

it.effect('an owner has nothing to unlink from', () =>
	Effect.map(
		HtmlScene.make(UnlinkShareNoDeps, { instance: shared('owner'), busy: false }),
		(scene) => scene.shared(I18n, englishIntl).expect(section).toBeAbsent(),
	),
)
