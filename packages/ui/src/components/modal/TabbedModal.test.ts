import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { FocusInputOnClick } from '../base/inputs/Input.ts'
import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import type { Icon } from '../../icons/Icon.ts'
import { I18n } from '../../providers/i18n.ts'
import { ScrollFadesMount } from './scroll-fades.ts'
import { TabbedModal, TabbedModalEvents, ViewportWidth } from './TabbedModal.ts'

const PaintbrushIcon: Icon = (h) => h.svg

const props = {
	open: true,
	header: 'Settings',
	selected: 'one',
	tabs: [
		{ value: 'one', label: 'One', icon: PaintbrushIcon, category: 'Display' },
		{ value: 'two', label: 'Two', icon: PaintbrushIcon, category: 'Display' },
	],
}

it.effect('picking a tab asks the parent to select it', () =>
	Effect.map(HtmlScene.make(TabbedModal, props), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.expectMount(ScrollFadesMount({ selected: 'one' }))
			.expectMount(ScrollFadesMount({ page: 'one' }))
			.mounted(ViewportWidth, 1200)
			.expect(HtmlLocator.role('button', { name: 'One' }))
			.toHaveAttributes({ 'aria-current': 'page' })
			.click(HtmlLocator.role('button', { name: 'Two' }))
			.emitted(TabbedModalEvents.Selected({ value: 'two' })),
	),
)

it.effect('searching lists what it finds, and Enter picks the one the arrows are on', () =>
	Effect.map(
		HtmlScene.make(TabbedModal, {
			...props,
			search: {
				placeholder: 'Search',
				noResults: 'Nothing found',
				entries: [
					{ id: 'memory', tab: 'two', title: 'Memory' },
					{ id: 'memories', tab: 'one', title: 'Memories' },
				],
			},
		}),
		(scene) => {
			const field = HtmlLocator.role('combobox', { name: 'Search' })
			return scene
				.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
				.expectMount(ScrollFadesMount({ selected: 'one' }))
				.expectMount(ScrollFadesMount({ page: 'one' }))
				.expectMount(FocusInputOnClick({}))
				.mounted(ViewportWidth, 1200)
				.type(field, 'memo')
				.expectMount(ScrollFadesMount({ selected: 'tabbed-modal-result-0' }))
				.expect(HtmlLocator.role('option', { name: /^Memory/ }))
				.toHaveAttributes({ 'aria-selected': 'true' })
				.keydown(field, 'ArrowDown')
				.keydown(field, 'Enter')
				.emitted(TabbedModalEvents.Selected({ value: 'one', found: 'memories' }))
				.expectMount(ScrollFadesMount({ selected: 'one' }))
				.expect(HtmlLocator.role('button', { name: 'One' }))
				.toExist()
		},
	),
)
