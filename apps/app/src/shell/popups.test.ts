import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Story } from 'effect/ui/testing'
import { expect } from 'vitest'

import { englishIntl } from '../i18n.ts'
import { ActionFailed } from '../playing/commands.ts'
import { WriteModpack } from '../playing/writeModpack.ts'
import { ProvidePopups, StartedModpackExport } from './popups.ts'

const pack = {
	instanceId: 'local:sky',
	path: 'C:/Packs/Sky.mrpack',
	name: 'Sky',
	versionId: '1.0.0',
	description: null,
	include: ['config'],
}

const started = Effect.map(Story.make(ProvidePopups, {}), (story) =>
	story
		.shared(I18n, englishIntl)
		.send(StartedModpackExport(pack))
		.expectExact(WriteModpack.make(pack)),
)

it.effect('a modpack export shows its popup once the file is written', () =>
	Effect.gen(function* () {
		const story = yield* started
		expect(story.model.popups).toEqual([])
		story.resolve(WriteModpack, Component.noop)
		expect(story.model.popups.map(({ popup }) => popup)).toEqual([
			{ _tag: 'ExportComplete', path: pack.path },
		])
	}),
)

it.effect('a failed modpack export says why', () =>
	Effect.map(started, (story) =>
		story.fail(WriteModpack, new ActionFailed({ reason: 'disk full' })).sent(
			Notifications,
			NotificationChange.Added({
				notification: { title: 'An error occurred', text: 'disk full', type: 'error' },
			}),
		),
	),
)
