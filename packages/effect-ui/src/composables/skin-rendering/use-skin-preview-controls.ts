import { Schema } from 'effect'

/**
 * Drag-to-rotate on the skin preview's canvas, as Model state. The canvas sends `pointerdown`
 * with `{ capturePointer: true }` (the browser releases the capture when the press ends),
 * `pointermove`, and `pointerup` and `pointerleave`; its parent's `click` asks `clickedCanvas`
 * whether the press was a click. A control inside the parent gets its own no-op `click` handler,
 * as the old `ignoreControlClick` stopped the click there.
 */
export const SkinPreviewControls = Schema.Struct({
	rotation: Schema.Number,
	dragging: Schema.Boolean,
	previousX: Schema.Number,
	hasDragged: Schema.Boolean,
})
export type SkinPreviewControls = typeof SkinPreviewControls.Type

export const initialSkinPreviewControls = (initialRotation?: number): SkinPreviewControls => ({
	rotation: (initialRotation ?? 15.75) + Math.PI,
	dragging: false,
	previousX: 0,
	hasDragged: false,
})

export const pressedPointer = (controls: SkinPreviewControls, x: number): SkinPreviewControls => ({
	...controls,
	dragging: true,
	previousX: x,
	hasDragged: false,
})

export const movedPointer = (controls: SkinPreviewControls, x: number): SkinPreviewControls =>
	controls.dragging
		? {
				...controls,
				rotation: controls.rotation + (x - controls.previousX) * 0.01,
				previousX: x,
				hasDragged: true,
			}
		: controls

export const releasedPointer = (controls: SkinPreviewControls): SkinPreviewControls => ({
	...controls,
	dragging: false,
})

/** A click ends a press: `clicked` is whether it was a click and not the end of a drag. */
export const clickedCanvas = (controls: SkinPreviewControls) => ({
	controls: { ...controls, hasDragged: false },
	clicked: !controls.hasDragged,
})
