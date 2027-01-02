import type { ActionEntry, ActivityPage, BackupsQueue } from '@amberite/contracts/core'
import { DropdownFilterBar } from '@amberite/ui/components/base/DropdownFilterBar'
import { TimeFramePicker } from '@amberite/ui/components/base/TimeFramePicker'
import { I18n } from '@amberite/ui/providers/i18n'
import { assert, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Activity, NearEnd } from './Activity.ts'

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

const queue: BackupsQueue = {
	activeOperations: [],
	options: { splitAutomatic: 0, splitManual: 5, limit: 5, interval: 24 },
	nextAutoBackupAt: null,
	manualCount: 1,
	autoCount: 0,
	backups: [
		{
			id: 'b1',
			name: 'Before update',
			createdAt: DateTime.makeUnsafe(0),
			status: 'done',
			size: null,
			automated: false,
			rotatesAt: null,
			history: [],
		},
	],
}

const survival = { coreId: 'core', serverId: 'survival', name: 'Survival' }

const scene = (steps: (scene: HtmlScene.Steps<typeof Activity>) => void) =>
	Effect.map(HtmlScene.make(Activity, { servers: [survival] }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loadedMany('backups', [{ args: { coreId: 'core', serverId: 'survival' }, value: queue }]),
		),
	)

const args = (scene: HtmlScene.Steps<typeof Activity>) =>
	scene.queryInfo.find((query) => query.name === 'activity')?.args

const rows = HtmlLocator.role('row')

it.effect('names who did what, and loads the next page as the end comes near', () =>
	scene((s) => {
		s.loaded('activity', [page([started, backedUp], 50)])
			.expect(rows)
			// The heading is a row too.
			.toHaveCount(3)
			.expect(HtmlLocator.role('table'))
			.toHaveText(/alice.*Started server.*bob.*Created backup.*Before update/)
			.mounted(NearEnd)
		assert.deepStrictEqual(s.loadingMore, ['activity'])
		s.loadedMore('activity', page([entry(0, 'alice', { _tag: 'ServerStopped' })], null))
			.expect(rows)
			.toHaveCount(4)
	}),
)

it.effect('asks the Core for only what the time frame, filters and order pick', () =>
	scene((s) => {
		const found = [page([started, backedUp], null)]
		s.loaded('activity', found)
		assert.notPropertyVal(args(s), 'from', null)
		assert.propertyVal(args(s), 'to', null)
		s.childEmit(TimeFramePicker, 'timeframe', {
			_tag: 'Changed',
			value: { _tag: 'Preset', preset: 'all_time' },
		})
			.loaded('activity', found)
			.childEmit(DropdownFilterBar, 'filters', {
				_tag: 'Changed',
				key: 'actions',
				values: ['BackupCreated'],
			})
			.loaded('activity', found)
			.childEmit(DropdownFilterBar, 'filters', { _tag: 'Changed', key: 'users', values: ['bob'] })
			.loaded('activity', found)
			.click(HtmlLocator.role('columnheader', { name: 'Time' }))
		assert.deepStrictEqual(args(s), {
			servers: [{ coreId: 'core', serverId: 'survival' }],
			actions: ['BackupCreated'],
			users: ['bob'],
			from: null,
			to: null,
			order: 'asc',
		})
		s.loaded('activity', found)
	}),
)

it.effect('says an empty log is empty only when nothing narrows it', () =>
	scene((s) => {
		const none = [{ entries: [], nextOffset: null, users: {} }]
		s.loaded('activity', none)
			.expect(Locator.text('No activity matches your filters.'))
			.toExist()
			.childEmit(TimeFramePicker, 'timeframe', {
				_tag: 'Changed',
				value: { _tag: 'Preset', preset: 'all_time' },
			})
			.loaded('activity', none)
			.expect(Locator.text('Perform an action on your server and you will see it here!'))
			.toExist()
	}),
)
