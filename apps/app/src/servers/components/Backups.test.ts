import { type Backup, type BackupsQueue, ServerBusy } from '@amberite/contracts/core'
import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { ServerFeedLost } from '@amberite/client-runtime/servers'
import { FitActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import {
	Backups,
	CreateServerBackup,
	deleteBackups,
	DeleteServerBackups,
	RestoreServerBackup,
} from './Backups.ts'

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

const queue = (backups: ReadonlyArray<Backup>): BackupsQueue => ({
	activeOperations: [],
	backups,
	options: { splitAutomatic: 3, splitManual: 3, limit: 6, interval: 24 },
	nextAutoBackupAt: null,
	manualCount: backups.length,
	autoCount: 0,
})

const scene = (running: boolean, steps: (scene: HtmlScene.Steps<typeof Backups>) => void) =>
	Effect.map(
		HtmlScene.make(Backups, { ...target, name: 'Survival', running, installing: false }),
		(scene) => steps(scene.shared(I18n, englishIntl)),
	)

/** The search field sits in the section, the backup's name in a form. */
const field = (container: 'section' | 'form') =>
	Locator.inside(Locator.tag(container), Locator.className('self-stretch'))

const button = (name: string) => HtmlLocator.role('button', { name })

/** The wide table's button; the narrow list draws its own, and CSS shows one of them. */
const inTable = (name: string) => button(name).pipe(Locator.inside(Locator.tag('table')))

it.effect('restores only a stopped server, and asks first', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({})]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.click(inTable('Restore'))
			.expect(Locator.text('Your server files will be replaced'))
			.toExist()
			.expectNone()
			.click(button('Restore backup'))
			.expectExact(RestoreServerBackup.make({ ...target, backupId: 'b1' }))
			.resolve(RestoreServerBackup, { _tag: 'Finished', kind: 'restore' }),
	),
)

it.effect('keeps the name of a backup the Core refused', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.click(button('Create backup').pipe(Locator.inside(Locator.tag('section'))))
			.type(HtmlLocator.role('textbox').pipe(Locator.inside(Locator.tag('form'))), 'Friday')
			.submit(Locator.tag('form'))
			.expectExact(CreateServerBackup.make({ ...target, name: 'Friday' }))
			.resolve(CreateServerBackup, {
				_tag: 'Failed',
				kind: 'create',
				title: 'Error creating backup',
				message: 'The disk is full.',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Error creating backup',
						text: 'The disk is full.',
						type: 'error',
					},
				}),
			)
			.submit(Locator.tag('form'))
			.expectExact(CreateServerBackup.make({ ...target, name: 'Friday' }))
			.resolve(CreateServerBackup, { _tag: 'Finished', kind: 'create' }),
	),
)

it.effect('deletes the selected backups together, after asking', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({}), backup({ id: 'b2', name: 'Weekly' })]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.childEmit(Checkbox, 'select-all', CheckboxEvents.Toggled({ checked: true }))
			.expectMount(FitActionBar({}))
			.click(button('Delete'))
			.expectNone()
			.click(button('Delete 2 backups'))
			.expectExact(DeleteServerBackups.make({ ...target, backupIds: ['b1', 'b2'] }))
			.resolve(DeleteServerBackups, { _tag: 'Finished', kind: 'delete' }),
	),
)

it.effect('does not restore over a running server', () =>
	scene(true, (s) =>
		s
			.loaded('backups', queue([backup({})]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.expect(inTable('Restore'))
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

it.effect('keeps the last list while the Core is away', () =>
	scene(false, (s) =>
		s
			.loaded('backups', queue([backup({})]))
			.expectMount(field('section'), FocusInputOnClick({}))
			.expectMount(field('form'), FocusInputOnClick({}))
			.loadFailed('backups', new ServerFeedLost({ message: 'The Core is offline.' }))
			.expect(Locator.text('Failed to load backups'))
			.toBeAbsent()
			.expect(inTable('Restore'))
			.toExist(),
	),
)

it.effect('counts only the backups the Core did not delete', () =>
	Effect.gen(function* () {
		expect(yield* deleteBackups('core', 'survival', ['b1', 'b2', 'b3'])).toEqual({
			_tag: 'Failed',
			kind: 'delete',
			title: 'Failed to delete 2 backups',
			message: 'A backup is copying the server. Try again once it is done.',
		})
	}).pipe(
		Effect.provide(
			Layer.mergeAll(
				Layer.mock(Backend)({ ReachCore: () => Effect.succeed({ ticket: 'ticket' }) } as never),
				Layer.mock(Cores)({
					client: () =>
						Effect.succeed({
							DeleteBackups: () =>
								Effect.fail(new ServerBusy({ serverId: 'survival', state: 'backingUp' })),
							WatchBackups: () => Stream.make(queue([backup({ id: 'b2' }), backup({ id: 'b3' })])),
						} as never),
				}),
			),
		),
	),
)
