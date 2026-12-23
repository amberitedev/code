import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../i18n.ts'
import { ActionFailed } from '../playing/commands.ts'
import { instance } from '../playing/testInstance.ts'
import { AddServerToInstance, AddServerToInstanceModalNoDeps } from './AddServerToInstance.ts'

const button = (name: string) => HtmlLocator.role('button', { name })

const scene = (having: ReadonlyArray<string>) =>
	Effect.map(
		HtmlScene.make(AddServerToInstanceModalNoDeps, {
			adding: {
				projectId: 'smp',
				name: 'Friendly SMP',
				address: 'play.example.net',
				contentKind: 'vanilla',
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('instances', [instance('Survival')])
				.loaded('having', having)
				.expectMount(FocusInputOnClick({})),
	)

it.effect('an instance shows the server as added once it went in, or can be tried again', () =>
	Effect.map(scene([]), (scene) =>
		scene
			.click(button('Add'))
			.expectExact(AddServerToInstance)
			.expect(button('Adding...'))
			.toBeDisabled()
			.fail(AddServerToInstance, new ActionFailed({ reason: 'No.' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not add Friendly SMP', text: 'No.', type: 'error' },
				}),
			)
			.click(button('Add'))
			.resolve(AddServerToInstance, Component.noop)
			.expect(button('Added'))
			.toBeDisabled(),
	),
)

it.effect('an instance that has the server already cannot get it again', () =>
	Effect.map(scene(['Survival']), (scene) => scene.expect(button('Added')).toBeDisabled()),
)
