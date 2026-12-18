import type { ActionEntry, ActivityPage } from '@amberite/contracts/core'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { assert, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Activity } from './Activity.ts'

const entry = (id: number, userId: string, action: ActionEntry['action']): ActionEntry => ({
	id,
	actor: { _tag: 'User', userId },
	action,
	level: 'info',
	serverId: 'survival',
	at: DateTime.makeUnsafe(Date.UTC(2026, 11, 1, 12, id)),
})

const page = (entries: ReadonlyArray<ActionEntry>, nextOffset: number | null): ActivityPage => ({
	entries,
	nextOffset,
	users: {
		alice: { username: 'alice', avatarUrl: null },
		bob: { username: 'bob', avatarUrl: null },
	},
})

const started = entry(2, 'alice', { _tag: 'ServerStarted' })
const backedUp = entry(1, 'bob', { _tag: 'BackupCreated', id: 'b1' })

const scene = (steps: (scene: HtmlScene.Steps<typeof Activity>) => void) =>
	Effect.map(HtmlScene.make(Activity, { coreId: 'core', serverId: 'survival' }), (scene) =>
		steps(scene.shared(I18n, englishIntl)),
	)

const args = (scene: HtmlScene.Steps<typeof Activity>) =>
	scene.queryInfo.find((query) => query.name === 'activity')?.args

it.effect('names who did what, and loads the next page on Load more', () =>
	scene((s) => {
		s.loaded('activity', [page([started, backedUp], 50)])
			.expect(HtmlLocator.role('listitem'))
			.toHaveCount(2)
			.expect(HtmlLocator.role('list'))
			.toHaveText(/alice server started.*bob backup created/)
			.click(HtmlLocator.role('button', { name: 'Load more' }))
		assert.deepStrictEqual(s.loadingMore, ['activity'])
		s.loadedMore('activity', page([entry(0, 'alice', { _tag: 'ServerStopped' })], null))
			.expect(HtmlLocator.role('listitem'))
			.toHaveCount(3)
			.expect(HtmlLocator.role('button', { name: 'Load more' }))
			.toBeAbsent()
	}),
)

it.effect('asks the Core for only the kinds and people picked', () =>
	scene((s) => {
		s.loaded('activity', [page([started, backedUp], null)])
			.click(HtmlLocator.role('button', { name: 'Backups' }))
			.loaded('activity', [page([backedUp], null)])
			.click(HtmlLocator.role('button', { name: 'bob' }))
		assert.deepStrictEqual(args(s), {
			coreId: 'core',
			serverId: 'survival',
			actions: [
				'BackupCreated',
				'BackupRestored',
				'BackupDeleted',
				'BackupRenamed',
				'BackupDownloaded',
				'BackupFailed',
			],
			users: ['bob'],
		})
		s.loaded('activity', [{ entries: [], nextOffset: null, users: {} }])
			.expect(Locator.text('Nothing matches'))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'bob' }))
			.toExist()
	}),
)
