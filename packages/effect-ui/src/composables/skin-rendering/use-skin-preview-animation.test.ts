import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
	createSkinPreviewAnimation,
	INTERACT_ANIMATION_NAME,
} from './use-skin-preview-animation.ts'

const makeClip = (name: string, duration = 2) =>
	new THREE.AnimationClip(name, duration, [
		new THREE.VectorKeyframeTrack('.position', [0, duration], [0, 0, 0, 0, 1, 0]),
	])

describe('createSkinPreviewAnimation', () => {
	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it('caps interact clip duration, starts base animation, and falls back after one-shot finishes', () => {
		vi.useFakeTimers()
		const root = new THREE.Object3D()
		const idle = makeClip('idle', 2)
		const interact = makeClip(INTERACT_ANIMATION_NAME, 3)
		const wave = makeClip('wave', 1)

		const controller = createSkinPreviewAnimation({
			baseAnimation: 'idle',
			randomAnimations: ['wave'],
			randomAnimationInterval: 5000,
			transitionDuration: 0.2,
		})

		controller.initializeAnimations(root, [idle, interact, wave])

		expect(interact.duration).toBe(0.5)
		expect(controller.getAvailableAnimations()).toEqual(['idle', INTERACT_ANIMATION_NAME, 'wave'])
		expect(controller.getState().currentAnimation).toBe('idle')

		expect(controller.playAnimation('wave')).toBe(true)
		expect(controller.getState().currentAnimation).toBe('wave')
		expect(controller.playAnimation('wave')).toBe(false)

		controller.updateAnimations(1.1)
		expect(controller.getState().currentAnimation).toBe('idle')

		controller.cleanupAnimationState(root)
		expect(controller.getAvailableAnimations()).toEqual([])
		expect(controller.getState().currentAnimation).toBe('')
	})

	it('builds click impulse energy, triggers damage flash at max energy, and decays over updates', () => {
		const controller = createSkinPreviewAnimation()

		for (let i = 0; i < 4; i++) {
			controller.playClickInteraction()
		}
		expect(controller.getState().damageFlashIntensity).toBe(0)

		controller.playClickInteraction()
		expect(controller.getState().damageFlashIntensity).toBeCloseTo(0.7)

		controller.updateAnimations(0.1)
		const mid = controller.getState()
		expect(mid.damageFlashIntensity).toBeCloseTo(0.35)
		expect(mid.clickImpulseScaleX).toBeGreaterThanOrEqual(1)
		expect(mid.clickImpulseScaleY).toBeLessThanOrEqual(1)

		// Cooldown prevents an immediate second flash even after energy hits max again.
		controller.playClickInteraction()
		expect(controller.getState().damageFlashIntensity).toBeCloseTo(0.35)

		controller.updateAnimations(3)
		const settled = controller.getState()
		expect(settled.damageFlashIntensity).toBe(0)
		expect(settled.clickImpulseOffsetX).toBe(0)
		expect(settled.clickImpulseRotationZ).toBe(0)
		expect(settled.clickImpulseScaleX).toBe(1)
		expect(settled.clickImpulseScaleY).toBe(1)
	})

	it('schedules random animations and cleans up timer on cleanupAnimationState', () => {
		vi.useFakeTimers()
		vi.spyOn(Math, 'random').mockReturnValue(0)
		const root = new THREE.Object3D()
		const controller = createSkinPreviewAnimation({
			baseAnimation: 'idle',
			randomAnimations: ['sub1', 'sub2'],
			randomAnimationInterval: 1000,
		})

		controller.initializeAnimations(root, [makeClip('idle'), makeClip('sub1'), makeClip('sub2')])
		vi.advanceTimersByTime(1000)
		expect(controller.getState().currentAnimation).toBe('sub1')

		controller.cleanupAnimationState(root)
		vi.advanceTimersByTime(5000)
		expect(controller.getState().currentAnimation).toBe('')
	})
})
