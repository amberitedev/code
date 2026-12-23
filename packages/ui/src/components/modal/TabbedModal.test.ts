import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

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
			.expectMount(ScrollFadesMount({}))
			.mounted(ViewportWidth, 1200)
			.expect(HtmlLocator.role('button', { name: 'One' }))
			.toHaveAttributes({ 'aria-current': 'page' })
			.click(HtmlLocator.role('button', { name: 'Two' }))
			.emitted(TabbedModalEvents.Selected({ value: 'two' })),
	),
)
