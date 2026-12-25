import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Popover } from 'effect/ui/kit'
import { it } from '@effect/vitest'

import { FALLBACK_LOCALE, makeVIntl } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { ColorPicker, ColorPickerEvents, FieldDrag } from './ColorPicker.ts'

it.effect('picks a colour from the hex box and the field, and commits it on close', () =>
	Effect.map(HtmlScene.make(ColorPicker, { value: '#ff0000', label: 'Colour' }), (scene) => {
		const hex = HtmlLocator.role('textbox', { name: 'Colour hex value' })
		const field = HtmlLocator.role('group', { name: 'Colour saturation and brightness' })
		return scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.childEmit(Popover, { _tag: 'RequestedOpen', triggerId: null, reason: 'trigger-press' })
			.emitted(ColorPickerEvents.Focus())
			.expectMount(FieldDrag({}))
			.type(hex, '00ff00')
			.keydown(hex, 'Enter')
			.emitted(ColorPickerEvents.Input({ value: '#00ff00' }))
			.keydown(field, 'ArrowDown', { shift: true })
			.emitted(ColorPickerEvents.Input({ value: '#00e600' }))
			.childEmit(Popover, { _tag: 'RequestedClose', reason: 'escape-key' })
			.emitted(ColorPickerEvents.Change({ value: '#ff0000' }))
	}),
)
