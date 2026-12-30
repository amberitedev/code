import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import {
	AllowThisComputer,
	SandboxSettingsFormEvents,
	SandboxSettingsFormNoDeps,
} from './SandboxSettingsForm.ts'

const settings = {
	mode: 'always',
	allowNetwork: true,
	allowDownloads: false,
	allowDocuments: false,
	extraPaths: ['C:/Shared'],
} as const

const sceneOf = (props: { readonly instance?: boolean }) =>
	Effect.map(HtmlScene.make(SandboxSettingsFormNoDeps, { settings, ...props }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('unavailable', null)
			.loaded('needsAllowing', true)
			.expectMount(FocusInputOnClick({})),
	)
const scene = sceneOf({})

const acknowledge = { _tag: 'Toggled', checked: true } as const
const disable = HtmlLocator.role('button', { name: 'Disable sandbox' })

it.effect('turns the sandbox off only once every risk is acknowledged', () =>
	Effect.map(scene, (s) =>
		s
			.click(HtmlLocator.role('switch', { name: 'Sandbox instances' }))
			.expectNone()
			.childEmit(Checkbox, 'risk-0', acknowledge)
			.childEmit(Checkbox, 'risk-1', acknowledge)
			.expect(disable)
			.toBeDisabled()
			.childEmit(Checkbox, 'risk-2', acknowledge)
			.expect(disable)
			.toBeDisabled(false)
			.click(disable)
			.emitted(SandboxSettingsFormEvents.Changed({ settings: { ...settings, mode: 'never' } })),
	),
)

// Its App settings are off when only this instance is sandboxed.
it.effect('an instance says when Windows did not allow this PC, and can ask again', () =>
	Effect.map(sceneOf({ instance: true }), (s) => {
		const allow = HtmlLocator.role('button', { name: 'Allow' })
		return s
			.click(allow)
			.expect(allow)
			.toBeDisabled()
			.resolve(AllowThisComputer, false)
			.expect(Locator.text(/^Windows did not allow it/))
			.toExist()
			.expect(allow)
			.toBeDisabled(false)
	}),
)

it.effect('adds a typed folder', () =>
	Effect.map(scene, (s) =>
		s
			.type(Locator.inside(Locator.tag('form'), HtmlLocator.role('textbox')), '  D:/Mods  ')
			.submit(Locator.tag('form'))
			.emitted(
				SandboxSettingsFormEvents.Changed({
					settings: { ...settings, extraPaths: ['C:/Shared', 'D:/Mods'] },
				}),
			),
	),
)
