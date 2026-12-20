import type { SharedInstanceHistoryEntry } from '@amberite/contracts/engine'
import { AvatarGroupFan } from '@amberite/ui/components/base/AvatarGroup'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { ChangeHistory, ShareHistoryNoDeps } from './ShareHistory.ts'

const entry = (version: number): SharedInstanceHistoryEntry => ({
	version,
	created: 0,
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.0',
	contentCount: 3,
	diffs: [],
	configFiles: [],
})

/** The part of a version's row that sits inside its button. */
const inRow = (title: string) =>
	Locator.inside(Locator.attr('aria-label', title), Locator.attr('data-avatar-group'))

const scene = (steps: (scene: HtmlScene.Steps<typeof ShareHistoryNoDeps>) => void) =>
	Effect.map(
		HtmlScene.make(ShareHistoryNoDeps, { where: { _tag: 'Local' }, instanceId: 'mine' }),
		(scene) =>
			steps(
				scene
					.shared(I18n, englishIntl)
					.loaded('history', [entry(2), entry(1)])
					.expectMount(inRow('No changes'), AvatarGroupFan({}))
					.expectMount(inRow('Shared'), AvatarGroupFan({})),
			),
	)

it.effect('keeps the latest version, which cannot be deleted', () =>
	scene((s) =>
		s
			.click(HtmlLocator.role('button', { name: 'No changes' }))
			.expect(HtmlLocator.role('button', { name: 'Delete' }))
			.toBeAbsent(),
	),
)

it.effect('deletes an older version once the owner confirms', () =>
	scene((s) =>
		s
			.click(HtmlLocator.role('button', { name: 'Shared' }))
			.click(HtmlLocator.role('button', { name: 'Delete' }))
			.childEmit(ConfirmModal, 'confirm', { _tag: 'Proceed' })
			.expectExact(
				ChangeHistory.make({
					where: { _tag: 'Local' },
					instanceId: 'mine',
					change: { _tag: 'Delete', version: 1 },
				}),
			)
			.resolve(ChangeHistory, { _tag: 'Done' }),
	),
)
