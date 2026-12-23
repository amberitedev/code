import type { ActiveOperation, Backup, BackupsQueue } from '@amberite/contracts/core'

import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Backups, DeleteServerBackups, RestoreServerBackup, StepServerBackup } from './Backups.ts'

const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 1))
const target = { coreId: 'core', serverId: 'survival' }

const backup = (overrides: Partial<Backup>): Backup => ({
	id: 'b1',
	name: 'Nightly',
	createdAt: at,
	status: 'done',
	size: 1024 ** 2,
	automated: false,
	rotatesAt: null,
	history: [],
	...overrides,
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

const scene = (running: boolean, steps: (scene: HtmlScene.Steps<typeof Backups>) => void) =>
	Effect.map(HtmlScene.make(Backups, { ...target, running }), (scene) =>
		steps(scene.shared(I18n, englishIntl)),
	)

/** The search field sits in the section, the backup's name in a form. */
const field = (container: 'section' | 'form') =>
	Locator.inside(Locator.tag(container), Locator.className('self-stretch'))

const button = (name: string) => HtmlLocator.role('button', { name })

it.effect('shows how far a running backup is, and cancels a queued one', () =>
	scene(false, (s) =>
		s
			.loaded(
				'backups',
				queue(
					[
						backup({ status: 'inProgress' }),
						backup({ id: 'b2', name: 'Weekly', status: 'pending' }),
					],
					[
						operation({ operationId: 1, startedAt: at, progress: 0.4 }),
						operation({ operationId: 2, backupId: 'b2' }),
					],
				),
			)
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.expect(Locator.text('Backing up Nightly'))
			.toExist()
			.expect(Locator.text('40%'))
			.toExist()
			.click(button('Cancel').pipe(Locator.inside(Locator.className('backup-operations'))))
			.expectExact(StepServerBackup.make({ ...target, step: { _tag: 'Cancel', operationId: 2 } }))
			.resolve(StepServerBackup, { _tag: 'Succeeded' }),
	),
)

it.effect('says a backup failed, retries it, and dismisses the prompt', () =>
	scene(false, (s) =>
		s
			.loaded(
				'backups',
				queue([
					backup({
						status: 'error',
						history: [
							{
								operationType: 'create',
								operationId: 7,
								state: 'failed',
								scheduledFor: at,
								startedAt: at,
								completedAt: at,
								error: 'The disk is full.',
								shouldPrompt: true,
								user: null,
							},
						],
					}),
				]),
			)
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.expect(Locator.text('Backing up Nightly failed'))
			.toExist()
			.click(button('Retry'))
			.expectExact(StepServerBackup.make({ ...target, step: { _tag: 'Retry', backupId: 'b1' } }))
			.resolve(StepServerBackup, { _tag: 'Succeeded' })
			.click(button('Dismiss'))
			.expectExact(StepServerBackup.make({ ...target, step: { _tag: 'Dismiss', operationId: 7 } }))
			.resolve(StepServerBackup, { _tag: 'Succeeded' }),
	),
)

it.effect('restores only a stopped server, and asks first', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({})]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.click(button('Restore'))
			.expect(Locator.text('Your server files will be replaced'))
			.toExist()
			.expectNone()
			.click(button('Restore backup'))
			.expectExact(RestoreServerBackup.make({ ...target, backupId: 'b1' }))
			.resolve(RestoreServerBackup, { _tag: 'Succeeded' }),
	),
)

it.effect('deletes the selected backups together, after asking', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({}), backup({ id: 'b2', name: 'Weekly' })]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.childEmit(Checkbox, 'select-all', CheckboxEvents.Toggled({ checked: true }))
			.click(button('Delete'))
			.expectNone()
			.click(button('Delete 2 backups'))
			.expectExact(DeleteServerBackups.make({ ...target, backupIds: ['b1', 'b2'] }))
			.resolve(DeleteServerBackups, { _tag: 'Succeeded' }),
	),
)

it.effect('does not restore over a running server', () =>
	scene(true, (s) =>
		s
			.loaded('backups', queue([backup({})]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.expect(button('Restore'))
			.toBeDisabled(),
	),
)

it.effect('makes no backup while every manual slot is taken', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({}), backup({ id: 'b2' }), backup({ id: 'b3' })]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.expect(button('Create backup').pipe(Locator.inside(Locator.tag('section'))))
			.toBeDisabled(),
	),
)
