import { InstallFailed, type Instance, type WorkflowRun } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Popover } from 'effect/ui/kit'
import { HtmlMount } from 'effect/ui/html'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { clientSettings } from '../settings/fixtures.ts'
import { DismissedUpload, Pushes } from '../sharing/pushes.ts'
import { DebugExports } from '../troubleshooting/debug-exports.ts'
import { announcementOf, see } from './announce.ts'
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

const tracked = (value: WorkflowRun, at: Partial<TrackedRun> = {}): TrackedRun => ({
	run: value,
	overall: 0,
	rate: null,
	eta: null,
	items: null,
	startedAt: 0,
	finishedAt: null,
	...at,
})
const error = new InstallFailed({
	phase: 'downloading_minecraft',
	kind: 'filesystem',
	cause: new Error('locked'),
})

const instance: Instance = {
	id: 'survival',
	kind: { _tag: 'Client' },
	path: 'survival',
	installStage: 'installed',
	name: 'Survival',
	iconPath: null,
	iconConfig: null,
	gameVersion: '1.21.1',
	protocolVersion: null,
	loader: 'fabric',
	loaderVersion: null,
	link: null,
	sharedInstance: null,
	quarantined: false,
	launchBlocked: false,
	contentLocked: false,
	updateChannel: 'release',
	created: DateTime.makeUnsafe(0),
	modified: DateTime.makeUnsafe(0),
	lastPlayed: null,
	submittedTimePlayed: 0,
	recentTimePlayed: 0,
	javaPath: null,
	extraLaunchArgs: null,
	customEnvVars: null,
	memory: null,
	forceFullscreen: null,
	gameResolution: null,
	hooks: { preLaunch: null, wrapper: null, postExit: null },
	sandbox: {
		mode: null,
		allowNetwork: null,
		allowDownloads: null,
		allowDocuments: null,
		extraPaths: null,
	},
	visibleTabs: { files: true, worlds: true, screenshots: true },
}

const local = { where: { _tag: 'Local' as const } }

it('keeps a run that finished, and forgets one that failed and was undone', () => {
	const running = track(new Map(), [run({})], 0)
	expect(only(track(running[0], [], 5))).toMatchObject({ finishedAt: 5 })
	const failed = track(running[0], [run({ status: { _tag: 'Failed', error } })], 1)
	const undoing = track(failed[0], [run({})], 2)
	expect(only(track(undoing[0], [], 3))).toBeUndefined()
	const retried = track(failed[0], [run({ phase: 'finalizing', progress: null })], 2)
	expect(only(track(retried[0], [], 3))).toMatchObject({ finishedAt: 3 })
})

it.effect(
	'is gone while there are no tasks, and lets a run be cancelled again when that did not work',
	() =>
		Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) =>
			scene
				.shared(I18n, englishIntl)
				.shared(DebugExports, { exports: [], choosing: [] })
				.shared(Pushes, { ongoing: [], uploads: [] })
				.loaded('settings', clientSettings)
				.loaded('cores', [])
				.loaded('runs', local, [])
				.expect(HtmlLocator.role('button'))
				.toBeAbsent()
				.loaded('runs', local, [tracked(run({}))])
				.expectMount(HtmlMount.Size())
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

it.effect('keeps a finished run until it is removed, with a link to its instance', () =>
	Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(DebugExports, { exports: [], choosing: [] })
			.shared(Pushes, { ongoing: [], uploads: [] })
			.loaded('settings', clientSettings)
			.loaded('cores', [])
			.loaded('runs', local, [tracked(run({ instanceId: 'survival' }), { finishedAt: 1 })])
			.loaded('instances', { ...local, instanceId: 'survival' }, instance)
			.expectMount(HtmlMount.Size())
			.childEmit(Popover, 'tasks', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.expect(HtmlLocator.role('link', { name: 'Open instance: Survival' }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Remove from history' }))
			.expect(HtmlLocator.role('link', { name: 'Open instance: Survival' }))
			.toBeAbsent(),
	),
)

it.effect('shows two running downloads with pictures side by side', () =>
	Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(DebugExports, { exports: [], choosing: [] })
			.shared(Pushes, { ongoing: [], uploads: [] })
			.loaded('settings', clientSettings)
			.loaded('cores', [])
			.loaded('runs', local, [
				tracked(run({ executionId: 'a', title: 'Survival', icon: 'a.png' })),
				tracked(run({ executionId: 'b', title: 'Creative', icon: 'b.png' })),
			])
			.expectMount(HtmlMount.Size())
			.childEmit(Popover, 'tasks', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.expect(Locator.text('Creative'))
			.toExist(),
	),
)

it.effect('shows how far an import is while it copies, and no bar before that', () =>
	Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) => {
		const copying = { workflow: 'ImportInstance', phase: 'preparing_instance' } as const
		scene
			.shared(I18n, englishIntl)
			.shared(DebugExports, { exports: [], choosing: [] })
			.shared(Pushes, { ongoing: [], uploads: [] })
			.loaded('settings', clientSettings)
			.loaded('cores', [])
			.loaded('runs', local, [tracked(run({ ...copying, progress: null }))])
			.expectMount(HtmlMount.Size())
			.childEmit(Popover, 'tasks', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.expect(HtmlLocator.role('progressbar'))
			.toBeAbsent()
			.loaded('runs', local, [tracked(run({ ...copying, progress: { current: 1, total: 4 } }))])
			.expect(HtmlLocator.role('progressbar'))
			.toExist()
	}),
)

it.effect('shows a push from its start until its row is removed', () =>
	Effect.map(HtmlScene.make(DownloadManagerNoDeps, {}), (scene) => {
		const upload = { id: 'push-0', instanceId: 'mine', instanceName: 'Skyblock', ended: null }
		scene
			.shared(I18n, englishIntl)
			.shared(DebugExports, { exports: [], choosing: [] })
			.shared(Pushes, { ongoing: [], uploads: [upload] })
			.loaded('settings', clientSettings)
			.loaded('cores', [])
			.loaded('runs', local, [])
			.keepPending('instances')
			.keepPending('bars')
			.expectMount(HtmlMount.Size())
			.childEmit(Popover, 'tasks', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.expect(Locator.text('Preparing update…'))
			.toExist()
			.loaded('bars', [
				{
					id: 'bar',
					message: '',
					total: 1,
					current: 0.5,
					kind: { _tag: 'SharedInstancePublish', instanceId: 'mine', instanceName: 'Skyblock' },
				},
			])
			.expect(Locator.text('Pushing update…'))
			.toExist()
			.shared(Pushes, {
				ongoing: [],
				uploads: [{ ...upload, ended: { at: 0, error: null, details: null } }],
			})
			.expect(Locator.text('Update pushed', { exact: false }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Remove from history' }))
			.sent(Pushes, DismissedUpload({ id: 'push-0' }))
	}),
)

it('announces what changed, but not what a list held when it loaded', () => {
	const list = (section: 'active' | 'attention' | 'complete', canceling = false) => [
		{ list: 'local', tasks: [{ id: 'run', section, canceling }] },
	]
	const empty = { lists: ['local'], sections: {} }
	const active = see(empty, list('active'))
	expect(announcementOf({ lists: [], sections: {} }, list('active'))).toBeNull()
	expect(announcementOf(empty, list('active'))).toEqual({ kind: 'started', id: 'run' })
	expect(announcementOf(active, list('active'))).toBeNull()
	expect(announcementOf(active, list('complete'))).toEqual({ kind: 'finished', id: 'run' })
	expect(announcementOf(active, list('attention'))).toEqual({ kind: 'failed', id: 'run' })
	expect(announcementOf(active, list('complete', true))).toBeNull()
})
