import { InstallFailed, type WorkflowRun } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Popover } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { clientSettings } from '../settings/fixtures.ts'
import { DebugExports } from '../troubleshooting/debug-exports.ts'
import { CancelRun, DownloadManagerNoDeps } from './DownloadManager.ts'
import { track, type TrackedRun } from './tracked-runs.ts'

const run = (at: Partial<WorkflowRun>): WorkflowRun => ({
	executionId: 'run',
	workflow: 'CreateInstance',
	instanceId: null,
	title: 'Survival',
	icon: null,
	status: { _tag: 'Running' },
	phase: 'downloading_minecraft',
	details: { type: 'empty' },
	progress: { current: 0, total: 1000 },
	...at,
})

const only = ([, [first]]: ReturnType<typeof track>) => first

it('measures a download between reports, and drops the rate once it stalls', () => {
	const start = track(new Map(), [run({ progress: { current: 100, total: 1000 } })], 0)
	expect(only(start)).toMatchObject({ rate: null, eta: null })
	const moved = track(start[0], [run({ progress: { current: 300, total: 1000 } })], 1000)
	expect(only(moved)).toMatchObject({ rate: 200, eta: 3.5 })
	const stalled = track(moved[0], [run({ progress: { current: 300, total: 1000 } })], 7000)
	expect(only(stalled)).toMatchObject({ rate: null, eta: null })
})

it('never takes a run back when a later step has nothing to count yet', () => {
	const half = track(new Map(), [run({ progress: { current: 500, total: 1000 } })], 0)
	const next = track(half[0], [run({ phase: 'preparing_java', progress: null })], 1000)
	expect(only(next)?.overall).toBe(only(half)?.overall)
})

const tracked = (value: WorkflowRun): TrackedRun => ({
	run: value,
	overall: 0,
	rate: null,
	eta: null,
})
const error = new InstallFailed({
	phase: 'downloading_minecraft',
	kind: 'filesystem',
	cause: new Error('locked'),
})
const local = { where: { _tag: 'Local' as const } }

it.effect(
	'is gone while there are no tasks, and lets a run be cancelled again when that did not work',
	() =>
		Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) =>
			scene
				.shared(I18n, englishIntl)
				.shared(DebugExports, { exports: [], choosing: [] })
				.loaded('settings', clientSettings)
				.loaded('cores', [])
				.loaded('runs', local, [])
				.expect(HtmlLocator.role('button'))
				.toBeAbsent()
				.loaded('runs', local, [tracked(run({}))])
				.childEmit(Popover, 'tasks', {
					_tag: 'RequestedOpen',
					triggerId: null,
					reason: 'trigger-press',
				})
				.click(HtmlLocator.role('button', { name: 'Cancel installation' }))
				.expect(Locator.text('Canceling installation…'))
				.toExist()
				.expect(HtmlLocator.role('button', { name: 'Cancel installation' }))
				.toBeDisabled()
				.fail(CancelRun, 'The Core is offline.')
				.sent(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: 'An error occurred',
							text: 'The Core is offline.',
							type: 'error',
						},
					}),
				)
				.click(HtmlLocator.role('button', { name: 'Cancel installation' }))
				.resolve(CancelRun, Component.noop)
				// Its cleanup failed, so the engine waits for another cancel.
				.loaded('runs', local, [tracked(run({ status: { _tag: 'Failed', error } }))])
				.expect(HtmlLocator.role('button', { name: 'Dismiss' }))
				.toBeEnabled(),
		),
)

it.effect('shows two running downloads with pictures side by side', () =>
	Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(DebugExports, { exports: [], choosing: [] })
			.loaded('settings', clientSettings)
			.loaded('cores', [])
			.loaded('runs', local, [
				tracked(run({ executionId: 'a', title: 'Survival', icon: 'a.png' })),
				tracked(run({ executionId: 'b', title: 'Creative', icon: 'b.png' })),
			])
			.childEmit(Popover, 'tasks', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.expect(Locator.text('Creative'))
			.toExist(),
	),
)
