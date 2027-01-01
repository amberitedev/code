import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Combobox } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { FocusInputOnClick } from './inputs/Input.ts'
import { SearchableCombobox, SearchableComboboxEvents } from './SearchableCombobox.ts'

const props = {
	options: [
		{ value: '1.21', label: '1.21' },
		{ value: '1.20.1', label: '1.20.1' },
	],
	value: null,
	placeholder: 'Select game version',
	emptyLabel: 'No versions available',
}

it.effect('picking an option reports its value', () =>
	Effect.map(HtmlScene.make(SearchableCombobox, props), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.expectMount(FocusInputOnClick({}))
			.childEmit(Combobox, 'list', { _tag: 'Picked', value: '1.20.1', reason: 'item-press' })
			.emitted(SearchableComboboxEvents.Selected({ value: '1.20.1' })),
	),
)

it.effect('stays closed when the list clears its text on the way out', () =>
	Effect.map(HtmlScene.make(SearchableCombobox, { ...props, value: '1.21' }), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.expectMount(FocusInputOnClick({}))
			.childEmit(Combobox, 'list', {
				_tag: 'RequestedOpen',
				reason: 'input-press',
			})
			.childEmit(Combobox, 'list', { _tag: 'RequestedClose', reason: 'escape-key' })
			.childEmit(Combobox, 'list', {
				_tag: 'RequestedInputValue',
				inputValue: '',
				reason: 'input-clear',
			})
			.expect(HtmlLocator.role('combobox'))
			.toHaveValue('1.21'),
	),
)
