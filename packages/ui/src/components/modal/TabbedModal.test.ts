import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import type { Icon } from '../../icons/Icon.ts'
import { TabbedModal, TabbedModalEvents } from './TabbedModal.ts'
import { ScrollFadesMount } from './scroll-fades.ts'

const PaintbrushIcon: Icon = (h) => h.svg

it.effect('picking a tab asks the parent to select it', () =>
	Effect.map(
		HtmlScene.make(TabbedModal, {
			open: true,
			header: 'Settings',
			selected: 'one',
			tabs: [
				{ value: 'one', label: 'One', icon: PaintbrushIcon, category: 'Display' },
				{ value: 'two', label: 'Two', icon: PaintbrushIcon, category: 'Display' },
			],
		}),
		(scene) =>
			scene
				.expectMount(ScrollFadesMount({ selected: 'one' }))
				.expectMount(ScrollFadesMount({}))
				.expect(HtmlLocator.role('button', { name: 'One' }))
				.toHaveAttributes({ 'aria-current': 'page' })
				.click(HtmlLocator.role('button', { name: 'Two' }))
				.emitted(TabbedModalEvents.Selected({ value: 'two' })),
	),
)
