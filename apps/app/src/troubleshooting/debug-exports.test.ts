import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Story } from 'effect/ui/testing'
import { expect } from 'vitest'

import { englishIntl } from '../i18n.ts'
import {
	CanceledDebugExport,
	ChooseExportFile,
	type ExportedInstance,
	isExporting,
	ProvideDebugExports,
	RequestedDebugExport,
	RevealedDebugExport,
	RevealExport,
} from './debug-exports.ts'

const instance: ExportedInstance = { id: 'local:sky', name: 'Sky Pack', iconPath: null }
const file = { id: 'export-1', path: 'C:/Desktop/debug.zip' }
const choose = ChooseExportFile.make({ title: 'Export debug info', instanceName: 'Sky Pack' })

const started = Effect.map(Story.make(ProvideDebugExports, {}), (story) =>
	story
		.shared(I18n, englishIntl)
		.send(RequestedDebugExport({ instance }))
		.expectExact(choose)
		.resolve(choose, file),
)

/** What the host reports for the one running export. */
const progressed = (stage: 'preparing' | 'exporting' | 'finishing') =>
	({
		_tag: 'Progressed',
		id: file.id,
		progress: { done: 5, total: 10, stage },
	}) as const

const runningKey = (subscriptions: ReadonlyArray<string>) => {
	expect(subscriptions).toHaveLength(1)
	return subscriptions[0] ?? ''
}

it.effect('an instance exports once at a time, and its saved zip can be shown', () =>
	Effect.gen(function* () {
		const story = yield* started
		expect(isExporting(story.model, instance.id)).toBe(true)
		expect(isExporting(story.model, null)).toBe(false)
		story.send(RequestedDebugExport({ instance })).expectExact()

		story
			.subscription(runningKey(story.subscriptions), { _tag: 'Finished', id: file.id, at: 0 })
			.send(RevealedDebugExport({ id: file.id }))
			.expectExact(RevealExport)
			.resolve(RevealExport, Component.noop)
		expect(isExporting(story.model, instance.id)).toBe(false)
		expect(story.subscriptions).toEqual([])
	}),
)

it.effect('canceling ends the export, until the host is putting the zip in place', () =>
	Effect.gen(function* () {
		const story = yield* started
		const key = runningKey(story.subscriptions)
		story.subscription(key, progressed('finishing')).send(CanceledDebugExport({ id: file.id }))
		expect(story.subscriptions).toEqual([key])

		story.subscription(key, progressed('exporting')).send(CanceledDebugExport({ id: file.id }))
		expect(story.subscriptions).toEqual([])
		expect(story.model.exports).toEqual([])
	}),
)

it.effect('a failed export says why and stays in the list', () =>
	Effect.gen(function* () {
		const story = yield* started
		story
			.subscription(runningKey(story.subscriptions), {
				_tag: 'Failed',
				id: file.id,
				error: 'disk full',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not export debug info', text: 'disk full', type: 'error' },
				}),
			)
		expect(story.model.exports.map(({ state }) => state)).toEqual([
			{ _tag: 'Failed', error: 'disk full' },
		])
	}),
)
