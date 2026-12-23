import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { FocusInputOnClick } from './inputs/Input.ts'
import { FocusPageInput, PageGap, PageGapEvents, pageItems } from './Pagination.ts'

it('shows the current page and the next one, with the ends and gaps around them', () => {
	expect(pageItems(1, 2)).toEqual([1, 2])
	expect(pageItems(1, 9)).toEqual([1, 2, '-', 9])
	expect(pageItems(5, 9)).toEqual([1, '-', 5, 6, '-', 9])
	expect(pageItems(9, 9)).toEqual([1, '-', 8, 9])
})

it.effect('the gap between page numbers takes a page to go to', () =>
	Effect.map(HtmlScene.make(PageGap, { count: 40, label: 'Go to page' }), (scene) => {
		const field = HtmlLocator.role('spinbutton', { name: 'Go to page' })
		return scene
			.click(HtmlLocator.role('button', { name: 'Go to page' }))
			.expectMount(FocusPageInput({}))
			.expectMount(FocusInputOnClick({}))
			.type(field, '12')
			.keydown(field, 'Enter')
			.emitted(PageGapEvents.Picked({ page: 12 }))
			.expect(field)
			.toBeAbsent()
	}),
)
