import { I18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { RestartApp } from '../shell/app-update.ts'
import {
	AppDirectoryNoDeps,
	CancelMove,
	ChangeDirectory,
	checkDirectory,
	PickDirectory,
} from './AppDirectory.ts'
import { clientSettings } from './fixtures.ts'

const button = (name: string) => HtmlLocator.role('button', { name })

const scene = (movingTo: string | null = null) =>
	Effect.map(HtmlScene.make(AppDirectoryNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('directory', { current: 'C:/Amberite', movingTo })
			.loaded('client', clientSettings)
			.loaded('info', {
				version: '1.0.0',
				platform: 'windows',
				osVersion: '11',
				dev: true,
				updatesEnabled: false,
			})
			.loaded('processes', []),
	)

it.effect('a pending move can be canceled or made now', () =>
	Effect.map(scene('D:/Games'), (scene) =>
		scene
			.click(button('Cancel move'))
			.expectExact(CancelMove)
			.resolve(CancelMove, Component.noop)
			.click(button('Move and restart now'))
			.expectExact(RestartApp)
			.resolve(RestartApp, Component.noop),
	),
)

it.effect('moves to a picked folder only once it is one the data can go to', () =>
	Effect.map(scene(), (scene) =>
		scene
			.click(button('Change directory'))
			.expect(button('Move and restart'))
			.toBeDisabled()
			.click(button('Choose a folder'))
			.expectExact(PickDirectory.make({ title: 'Select a new app directory' }))
			.resolve(PickDirectory, 'C:\\amberite\\data')
			.expect(Locator.text(/can't be inside your current app directory/))
			.toExist()
			.expect(button('Move and restart'))
			.toBeDisabled()
			.click(button('C:\\amberite\\data'))
			.expectExact(PickDirectory)
			.resolve(PickDirectory, 'D:\\Games')
			.click(button('Move and restart'))
			.expectExact(ChangeDirectory.make({ customDir: 'D:\\Games' }))
			.resolve(ChangeDirectory, Component.noop)
			.expectExact(RestartApp)
			.resolve(RestartApp, Component.noop),
	),
)

it('checks a new app directory against the current one', () => {
	expect(checkDirectory('C:\\Amberite\\', 'c:/amberite', true)).toBe('same')
	expect(checkDirectory('/home/me/amberite', '/home/me', false)).toBe('nested')
	expect(checkDirectory('/data/amberite', '/data/amberite-2', false)).toBeNull()
	expect(checkDirectory('C:/Amberite', 'D:\\', true)).toBe('driveRoot')
})
