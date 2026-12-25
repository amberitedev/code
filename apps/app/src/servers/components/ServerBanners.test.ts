import type { ActiveOperation, Backup, BackupsQueue, Server } from '@amberite/contracts/core'
import { InstallFailed, type WorkflowRun } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { StepServerBackup } from '../stepBackup.ts'
import { CancelInstall, RetryInstall, ServerBanners } from './ServerBanners.ts'

const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 1))
const target = { coreId: 'core', serverId: 'survival' }
const button = (name: string) => HtmlLocator.role('button', { name })

const backup = (id: string, name: string, history: Backup['history'] = []): Backup => ({
	id,
	name,
	createdAt: at,
	status: history.length === 0 ? 'inProgress' : 'error',
	size: null,
	automated: false,
	rotatesAt: null,
	history,
})

const operation = (overrides: Partial<ActiveOperation>): ActiveOperation => ({
	backupId: 'b1',
	operationType: 'create',
	operationId: 1,
	scheduledFor: at,
	startedAt: null,
	progress: null,
	user: null,
	...overrides,
})

const queue = (
	backups: ReadonlyArray<Backup>,
	activeOperations: ReadonlyArray<ActiveOperation> = [],
): BackupsQueue => ({
	activeOperations,
	backups,
	options: { splitAutomatic: 3, splitManual: 3, limit: 6, interval: 24 },
	nextAutoBackupAt: null,
	manualCount: backups.length,
	autoCount: 0,
})

const failedOperation = {
	operationType: 'create',
	operationId: 7,
	state: 'failed',
	scheduledFor: at,
	startedAt: at,
	completedAt: at,
	error: 'The disk is full.',
	shouldPrompt: true,
	user: null,
} as const

const failedInstall: WorkflowRun = {
	executionId: 'run-1',
	workflow: 'InstallPackToExistingInstance',
	instanceId: 'survival',
	title: '',
	icon: null,
	status: {
		_tag: 'Failed',
		error: new InstallFailed({ phase: 'downloading_content', kind: 'network', cause: null }),
	},
	phase: 'downloading_content',
	details: { type: 'empty' },
	progress: null,
}

const scene = (
	{ installs, backups }: { installs: ReadonlyArray<WorkflowRun>; backups: BackupsQueue },
	steps: (scene: HtmlScene.Steps<typeof ServerBanners>) => void,
	server: Partial<Server> = {},
) =>
	Effect.map(
		HtmlScene.make(ServerBanners, {
			coreId: 'core',
			server: onCore('survival', server).server,
			isOwner: true,
		}),
		(scene) =>
			steps(
				scene.shared(I18n, englishIntl).loaded('installs', installs).loaded('backups', backups),
			),
	)

it.effect('a failed install says why, and is retried or dismissed', () =>
	scene({ installs: [failedInstall], backups: queue([]) }, (s) =>
		s
			.expect(Locator.text('Failed to install modpack'))
			.toExist()
			.expect(Locator.text('The install stopped at its downloading content step.'))
			.toExist()
			.click(button('Retry'))
			.expectExact(
				RetryInstall.make({
					coreId: 'core',
					executionId: 'run-1',
					workflow: 'InstallPackToExistingInstance',
				}),
			)
			.resolve(RetryInstall, { _tag: 'Succeeded' })
			.click(button('Dismiss'))
			.expectExact(CancelInstall.make({ coreId: 'core', executionId: 'run-1' }))
			.resolve(CancelInstall, { _tag: 'Succeeded' }),
	),
)

it.effect('a queued backup can be cancelled, one that runs cannot', () =>
	scene(
		{
			installs: [],
			backups: queue(
				[backup('b1', 'Nightly'), backup('b2', 'Weekly')],
				[
					operation({ operationId: 1, startedAt: at, progress: 0.4 }),
					operation({ operationId: 2, backupId: 'b2' }),
				],
			),
		},
		(s) =>
			s
				.expect(Locator.text('Creating backup'))
				.toExist()
				.click(button('2 alerts'))
				.expect(button('Cancel'))
				.toHaveCount(1)
				.click(button('Cancel'))
				.expectExact(StepServerBackup.make({ ...target, step: { _tag: 'Cancel', operationId: 2 } }))
				.resolve(StepServerBackup, { _tag: 'Succeeded' }),
	),
)

it.effect('puts what failed in front, retries it, and dismisses all that ended', () =>
	scene(
		{
			installs: [],
			backups: queue(
				[backup('b1', 'Nightly', [failedOperation]), backup('b2', 'Weekly')],
				[operation({ operationId: 2, backupId: 'b2', startedAt: at })],
			),
		},
		(s) =>
			s
				.expect(Locator.text('The disk is full.'))
				.toExist()
				.click(button('Retry'))
				.expectExact(StepServerBackup.make({ ...target, step: { _tag: 'Retry', backupId: 'b1' } }))
				.resolve(StepServerBackup, { _tag: 'Succeeded' })
				.click(button('Dismiss all'))
				.expectExact(
					StepServerBackup.make({ ...target, step: { _tag: 'Dismiss', operationId: 7 } }),
				)
				.resolve(StepServerBackup, { _tag: 'Succeeded' }),
	),
)

it.effect('a failed restore is made again once the server is stopped', () =>
	scene(
		{
			installs: [],
			backups: queue([backup('b1', 'Nightly', [{ ...failedOperation, operationType: 'restore' }])]),
		},
		(s) =>
			s
				.click(button('Retry'))
				.expectExact(
					StepServerBackup.make({
						...target,
						step: { _tag: 'RetryRestore', backupId: 'b1', operationId: 7 },
					}),
				)
				.resolve(StepServerBackup, { _tag: 'Succeeded' }),
		{ power: 'stopped' },
	),
)

it.effect('says nothing of a scheduled backup that worked', () => {
	const made = { ...failedOperation, state: 'completed', error: null } as const
	return scene(
		{
			installs: [],
			backups: queue([
				{ ...backup('b1', 'Hourly', [made]), automated: true },
				backup('b2', 'Mine', [made]),
			]),
		},
		(s) => s.expect(button('Dismiss')).toExist().expect(button('2 alerts')).toBeAbsent(),
	)
})

it.effect('offers to push changes once someone installed the share', () => {
	return scene(
		{ installs: [], backups: queue([]) },
		(s) =>
			s
				.loaded('players', {
					players: [
						{
							id: 'bob',
							username: 'Bob',
							displayName: null,
							avatarUrl: null,
							joinedAt: '2026-12-01T00:00:00Z',
							lastPlayed: null,
							method: 'direct',
						},
					],
					links: [],
				})
				.loaded('preview', {
					sharedInstanceId: 'share',
					latestVersion: 1,
					diffs: [
						{
							type: 'added',
							projectId: 'sodium',
							projectName: 'Sodium',
							fileName: null,
							currentVersionName: null,
							newVersionName: null,
						},
					],
					files: [],
				})
				.click(button('Push update'))
				.childEmit(PublishModal, 'push', { _tag: 'Closed', pushed: 'share' }),
		{ sharedInstanceId: 'share' },
	)
})
