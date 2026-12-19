import { describe, expect, it } from 'vite-plus/test'

import {
	computeSkinPreviewFit,
	createSkinPreviewFitLock,
	resetSkinPreviewFitLock,
	type SkinPreviewFitInputs,
} from './use-skin-preview-fit.ts'

const baseInputs = (overrides: Partial<SkinPreviewFitInputs> = {}): SkinPreviewFitInputs => ({
	containerSize: { width: 400, height: 600 },
	framing: 'page',
	modelRotation: Math.PI,
	hasSubtitle: false,
	hasNametagBadge: false,
	subtitleWrapped: false,
	modelCenter: [0, 1, 0],
	modelSize: [1, 2, 0.5],
	visibleBounds: { min: [-0.5, 0, -0.25], max: [0.5, 2, 0.25] },
	isModelLoaded: true,
	...overrides,
})

describe('use-skin-preview-fit', () => {
	it('computes fitted camera, model offset, spotlight, and overlay positions on page framing', () => {
		const inputs = baseInputs({ nametag: 'Steve', hasNametagBadge: true, hasSubtitle: true })
		const lock = createSkinPreviewFitLock(inputs, null)
		expect(lock).not.toBeNull()

		const result = computeSkinPreviewFit(inputs, lock)
		expect(result.fitEnabled).toBe(true)
		expect(result.hasResolvedFit).toBe(true)
		expect(result.resolvedFitPadding.top).toBe(0.28)
		expect(result.resolvedFitPadding.bottom).toBe(0.3)
		expect(result.modelOffset).toEqual([-0, -1, -0])
		expect(result.modelGroupPosition).toEqual([0, 0, 0])
		expect(result.modelGroupScale).toEqual([1, 1, 1])
		expect(result.cameraConfig.fov).toBe(35)
		expect(result.cameraConfig.position[2]).toBeLessThan(0)
		expect(result.projectedVisibleBounds).not.toBeNull()
		expect(result.previewControlsPositionStyle.top).toMatch(/px$/)
		expect(result.subtitlePositionStyle.top).toMatch(/px$/)
		expect(result.nametagTop).toMatch(/px$/)
		expect(result.spotlightPosition).toEqual([0, -1.02, 0])
		expect(result.spotlightScale).toEqual([0.8, 0.8, 0.8])
	})

	it('falls back to legacy manual framing when scale or fov is given without fit: true', () => {
		const inputs = baseInputs({ scale: 1.5, subtitleWrapped: true })
		const result = computeSkinPreviewFit(inputs, null)

		expect(result.fitEnabled).toBe(false)
		expect(result.hasResolvedFit).toBe(true)
		expect(result.modelOffset).toEqual([0, 0, 0])
		expect(result.modelGroupPosition[0]).toBe(0)
		expect(result.modelGroupPosition[1]).toBeCloseTo(-0.075)
		expect(result.modelGroupPosition[2]).toBe(1.95)
		expect(result.modelGroupScale[0]).toBeCloseTo(1.2)
		expect(result.modelGroupScale[1]).toBeCloseTo(1.2)
		expect(result.modelGroupScale[2]).toBeCloseTo(1.2)
		expect(result.cameraConfig).toEqual({
			fov: 40,
			position: [0, 1.5, -3.25],
			target: [0, 1, 0],
		})
		expect(result.projectedVisibleBounds).toBeNull()
		expect(result.nametagTop).toBe('18%')
		expect(result.previewControlsPositionStyle).toEqual({ bottom: 'calc(15% + 64px)' })
		expect(result.subtitlePositionStyle).toEqual({ bottom: 'calc(15% - 32px)' })
	})

	it('locks fit inputs against rotation changes and resets when requested', () => {
		const initial = baseInputs({ modelRotation: 0 })
		const lock = createSkinPreviewFitLock(initial, null)
		const rotated = baseInputs({ modelRotation: 1.2 })

		expect(createSkinPreviewFitLock(rotated, lock)).toBe(lock)
		const lockedResult = computeSkinPreviewFit(rotated, lock)
		expect(lockedResult.fitModelRotation).toBe(0)

		const nextLock = resetSkinPreviewFitLock(rotated)
		expect(nextLock?.rotation).toBe(1.2)
	})

	it('does not create a lock before model loads or when container size is unusable', () => {
		expect(createSkinPreviewFitLock(baseInputs({ isModelLoaded: false }), null)).toBeNull()
		expect(
			createSkinPreviewFitLock(baseInputs({ containerSize: { width: 1, height: 1 } }), null),
		).toBeNull()
	})
})
