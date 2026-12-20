import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { FocusInputOnClick } from './inputs/Input.ts'
import { SearchableCombobox, SearchableComboboxEvents } from './SearchableCombobox.ts'

const props = {
	options: [
		{ value: '1.21', label: '1.21' },
		{ value: '1.20.1', label: '1.20.1' },
	],
	value: null,
	placeholder: 'Select game version',
	searchPlaceholder: 'Search game version...',
	emptyLabel: 'No versions available',
}

it.effect('picking an option reports its value', () =>
	Effect.map(HtmlScene.make(SearchableCombobox, props), (scene) =>
		scene
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('option', { name: '1.20.1' }))
			.emitted(SearchableComboboxEvents.Selected({ value: '1.20.1' })),
	),
)
