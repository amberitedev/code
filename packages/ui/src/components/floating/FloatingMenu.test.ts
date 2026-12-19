import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { FloatingMenu, FloatingMenuEvents } from './FloatingMenu.ts'

const item = HtmlLocator.role('button', { name: 'New file' })

// An event reaches only the innermost element that handles it, so an item's own `click` handler
// used to keep the panel's from closing the menu.
it.effect('closeOnClick closes the menu when an item with its own click handler is picked', () =>
	Effect.map(
		HtmlScene.make(
			FloatingMenu,
			{ label: 'Create', closeOnClick: true, open: true },
			{
				slots: (h) => ({
					default: 'Create',
					popper: h.button.on('click', () => undefined).children('New file'),
				}),
			},
		),
		(scene) =>
			scene
				.expect(item)
				.toExist()
				.click(item)
				.emitted(FloatingMenuEvents.Closed())
				.expect(item)
				.toBeAbsent(),
	),
)
