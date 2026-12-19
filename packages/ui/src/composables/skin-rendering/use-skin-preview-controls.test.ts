import { expect, it } from 'vite-plus/test'

import {
	clickedCanvas,
	initialSkinPreviewControls,
	movedPointer,
	pressedPointer,
	releasedPointer,
} from './use-skin-preview-controls.ts'

it('dragging turns the model by 0.01 radians a pixel, and the click that ends it is no click', () => {
	const start = initialSkinPreviewControls(0)
	const dragged = releasedPointer(movedPointer(pressedPointer(start, 100), 150))
	expect(dragged.rotation).toBeCloseTo(start.rotation + 0.5)
	const { controls, clicked } = clickedCanvas(dragged)
	expect(clicked).toBe(false)
	expect(clickedCanvas(controls).clicked).toBe(true)
})

it('a move without a press does nothing', () => {
	const start = initialSkinPreviewControls()
	expect(movedPointer(start, 300)).toBe(start)
	expect(start.rotation).toBeCloseTo(15.75 + Math.PI)
})
