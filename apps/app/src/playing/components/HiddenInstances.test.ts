import { knownAccount } from '@amberite/client-runtime/queries/account.testing'
import type { AccountState } from '@amberite/contracts/desktop'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Menu, MenuEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { SetInstanceHidden } from '../commands.ts'
import { instance, share } from '../testInstance.ts'
import { HiddenInstancesSettingsNoDeps } from './HiddenInstances.ts'

const rows = HtmlLocator.role('button', { name: /^(Open|Install) / })
const firstRow = Locator.make('the first row', (root) => Locator.all(root, rows).slice(0, 1))

const scene = (account: AccountState) =>
	Effect.map(HtmlScene.make(HiddenInstancesSettingsNoDeps, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('account', account)
			.loaded('instances', [instance('Survival'), instance('Hidden'), instance('Old')])
			.loaded('hidden', ['Old', 'Creative', 'Hidden'])
			.loaded('processes', [])
			.loaded('launching', []),
	)

it.effect('lists only what is hidden, last hidden first, and shows one in the library again', () =>
	Effect.map(scene(knownAccount('me', [share('Creative'), share('Modded')])), (scene) =>
		scene
			.loaded('owners', [{ ...knownAccount('friend').user, username: 'Alex' }])
			.expect(rows)
			.toHaveCount(3)
			.expect(firstRow)
			.toHaveAttribute('aria-label', 'Open Old')
			.expect(HtmlLocator.role('button', { name: 'Install Creative' }))
			.toExist()
			.expect(HtmlLocator.role('img', { name: 'Shared by Alex' }))
			.toExist()
			.childEmit(
				Menu,
				'more:Creative',
				MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: null }),
			)
			.childEmit(Menu, 'more:Creative', MenuEvents.Picked({ value: 'hide' }))
			.expectExact(SetInstanceHidden)
			.resolve(SetInstanceHidden, Component.noop),
	),
)

it.effect('shows nothing while signed out, as only an account hides from its library', () =>
	Effect.map(scene({ _tag: 'SignedOut' }), (scene) =>
		scene.expect(HtmlLocator.role('heading', { name: 'Hidden instances' })).toBeAbsent(),
	),
)
