import { after } from '../../utils/timer.ts'
import { Effect, Random } from 'effect'
import * as THREE from 'three'

import { useDebugLogger } from '../debug-logger.ts'
import type { SkinPreviewAnimationConfig } from './types.ts'

const debug = useDebugLogger('SkinPreviewAnimation')

type AnimationFinishedListener = (
	event: THREE.AnimationMixerEventMap['finished'] & {
		readonly type: 'finished'
		readonly target: THREE.AnimationMixer
	},
) => void

export const INTERACT_ANIMATION_NAME = 'interact'

const INTERACT_VISIBLE_DURATION_SECONDS = 0.5
const CLICK_IMPULSE_MAX_ENERGY = 5
const CLICK_IMPULSE_ENERGY_PER_CLICK = 1
const DAMAGE_FLASH_MIN_CLICKS_PER_SECOND = 2
const CLICK_IMPULSE_DECAY_PER_SECOND =
	DAMAGE_FLASH_MIN_CLICKS_PER_SECOND * CLICK_IMPULSE_ENERGY_PER_CLICK
const CLICK_IMPULSE_BASE_SPEED = 18
const CLICK_IMPULSE_SPEED_BOOST = 7
const CLICK_IMPULSE_OFFSET_X = 0.035
const CLICK_IMPULSE_ROTATION_Z = 0.055
const CLICK_IMPULSE_SCALE_X = 0.018
const CLICK_IMPULSE_SCALE_Y = 0.025
const DAMAGE_FLASH_DURATION_SECONDS = 0.2
const DAMAGE_FLASH_REPEAT_DELAY_SECONDS = 0.5
const DAMAGE_FLASH_MAX_INTENSITY = 0.7

export interface SkinPreviewAnimationState {
	readonly currentAnimation: string
	readonly clickImpulseOffsetX: number
	readonly clickImpulseRotationZ: number
	readonly clickImpulseScaleX: number
	readonly clickImpulseScaleY: number
	readonly damageFlashIntensity: number
}

export interface SkinPreviewAnimationController {
	readonly getState: () => SkinPreviewAnimationState
	readonly setConfig: (nextConfig: SkinPreviewAnimationConfig | undefined) => void
	readonly initializeAnimations: (loadedScene: THREE.Object3D, clips: THREE.AnimationClip[]) => void
	readonly playAnimation: (name: string, immediate?: boolean) => boolean
	readonly playClickInteraction: () => void
	readonly stopAnimations: () => void
	readonly getAvailableAnimations: () => string[]
	readonly cleanupAnimationState: (root: THREE.Object3D | null) => void
	readonly updateAnimations: (deltaSeconds?: number) => void
}

/**
 * Imperative Three.js animation controller for the 3D skin preview (`useSkinPreviewAnimation`).
 * Owns the `THREE.AnimationMixer`, random idle loop, click-impulse shake/squash, and damage flash.
 * Lives behind the skin preview's Mount rather than Vue refs.
 */
export function createSkinPreviewAnimation(
	initialConfig?: SkinPreviewAnimationConfig,
): SkinPreviewAnimationController {
	let animationConfig: SkinPreviewAnimationConfig | undefined = initialConfig
	let mixer: THREE.AnimationMixer | null = null
	let actions: Record<string, THREE.AnimationAction> = {}
	const clock = new THREE.Clock()
	let currentAnimation = ''
	let cancelRandomAnimation: (() => void) | null = null
	let lastRandomAnimation = ''
	const animationFinishedListeners: AnimationFinishedListener[] = []

	let clickImpulseEnergy = 0
	let clickImpulsePhase = 0
	let clickImpulseOffsetX = 0
	let clickImpulseRotationZ = 0
	let clickImpulseScaleX = 1
	let clickImpulseScaleY = 1
	let damageFlashIntensity = 0

	let damageFlashRemainingSeconds = 0
	let damageFlashCooldownSeconds = 0

	const getBaseAnimation = () => animationConfig?.baseAnimation ?? ''
	const getRandomAnimations = () => animationConfig?.randomAnimations ?? []
	const getTransitionDuration = () => animationConfig?.transitionDuration || 0.3

	function clearRandomAnimationTimer() {
		cancelRandomAnimation?.()
		cancelRandomAnimation = null
	}

	function addAnimationFinishedListener(listener: AnimationFinishedListener) {
		mixer?.addEventListener('finished', listener)
		animationFinishedListeners.push(listener)
	}

	function removeAnimationFinishedListener(
		listener: AnimationFinishedListener,
		targetMixer = mixer,
	) {
		targetMixer?.removeEventListener('finished', listener)

		const index = animationFinishedListeners.indexOf(listener)
		if (index !== -1) {
			animationFinishedListeners.splice(index, 1)
		}
	}

	function clearAnimationFinishedListeners(targetMixer = mixer) {
		animationFinishedListeners.forEach((listener) => {
			targetMixer?.removeEventListener('finished', listener)
		})
		animationFinishedListeners.length = 0
	}

	function setupRandomAnimationLoop() {
		const interval = animationConfig?.randomAnimationInterval || 10000

		function scheduleNextAnimation() {
			clearRandomAnimationTimer()

			cancelRandomAnimation = after(interval, () => {
				const randomAnimations = getRandomAnimations()
				const baseAnimation = getBaseAnimation()
				if (randomAnimations.length > 0 && currentAnimation === baseAnimation) {
					const availableAnimations = randomAnimations.filter(
						(anim) => anim !== lastRandomAnimation,
					)
					const animationsToChooseFrom =
						availableAnimations.length > 0 ? availableAnimations : randomAnimations

					const randomIndex = Effect.runSync(
						Random.nextIntBetween(0, animationsToChooseFrom.length),
					)
					const randomAnimationName = animationsToChooseFrom[randomIndex]

					if (randomAnimationName && actions[randomAnimationName]) {
						lastRandomAnimation = randomAnimationName
						playRandomAnimation(randomAnimationName)
					}
				} else {
					scheduleNextAnimation()
				}
			})
		}

		scheduleNextAnimation()
	}

	function playRandomAnimation(name: string) {
		const action = actions[name]
		if (!mixer || !action) {
			debug(`Animation "${name}" not found!`)
			return
		}

		if (currentAnimation === name && action.isRunning()) {
			debug(`Animation "${name}" is already running, ignoring request`)
			return
		}

		const baseAnimation = getBaseAnimation()
		const transitionDuration = getTransitionDuration()
		const baseAction = baseAnimation ? actions[baseAnimation] : undefined
		if (baseAction?.isRunning()) {
			baseAction.fadeOut(transitionDuration)
		}

		action.reset()
		action.setLoop(THREE.LoopOnce, 1)
		action.clampWhenFinished = true
		action.setEffectiveTimeScale(1)
		action.fadeIn(transitionDuration)
		action.play()

		currentAnimation = name

		const onFinished: AnimationFinishedListener = (event) => {
			if (event.action === action) {
				removeAnimationFinishedListener(onFinished)
				const currentBase = getBaseAnimation()
				const fade = getTransitionDuration()
				if (currentAnimation === name && currentBase) {
					action.fadeOut(fade)
					const nextBaseAction = actions[currentBase]
					if (nextBaseAction) {
						nextBaseAction.reset()
						nextBaseAction.setEffectiveTimeScale(1)
						nextBaseAction.fadeIn(fade)
						nextBaseAction.play()
						currentAnimation = currentBase

						setupRandomAnimationLoop()
					}
				}
			}
		}

		addAnimationFinishedListener(onFinished)
	}

	function playAnimation(name: string, immediate = false) {
		const action = actions[name]
		if (!mixer || !action) {
			debug(`Animation "${name}" not found!`)
			return false
		}

		const baseAnimation = getBaseAnimation()
		const transitionDuration = getTransitionDuration()

		if (currentAnimation === name && action.isRunning() && name !== baseAnimation) {
			debug(`Animation "${name}" is already running, ignoring request`)
			return false
		}

		Object.entries(actions).forEach(([actionName, actionInstance]) => {
			if (actionName !== name && actionInstance.isRunning()) {
				actionInstance.fadeOut(transitionDuration)
			}
		})

		action.reset()

		if (name === baseAnimation) {
			action.setLoop(THREE.LoopRepeat, Infinity)
		} else {
			action.setLoop(THREE.LoopOnce, 1)
			action.clampWhenFinished = true

			const onFinished: AnimationFinishedListener = (event) => {
				if (event.action === action) {
					removeAnimationFinishedListener(onFinished)
					const currentBase = getBaseAnimation()
					const fade = getTransitionDuration()
					if (currentAnimation === name && currentBase) {
						action.fadeOut(fade)
						const baseAction = actions[currentBase]
						if (baseAction) {
							baseAction.reset()
							baseAction.fadeIn(fade)
							baseAction.play()
							currentAnimation = currentBase
						}
					}
				}
			}

			addAnimationFinishedListener(onFinished)
		}

		if (immediate) {
			action.setEffectiveWeight(1)
		} else {
			action.fadeIn(transitionDuration)
		}
		action.play()

		if (immediate) {
			mixer.update(0)
		}

		currentAnimation = name
		return true
	}

	function initializeAnimations(loadedScene: THREE.Object3D, clips: THREE.AnimationClip[]) {
		if (!clips || clips.length === 0) {
			debug('No animation clips found in the model')
			return
		}

		mixer = new THREE.AnimationMixer(loadedScene)
		clock.start()
		actions = {}

		clips.forEach((clip) => {
			if (clip.name === INTERACT_ANIMATION_NAME) {
				clip.duration = INTERACT_VISIBLE_DURATION_SECONDS
			}

			const action = mixer!.clipAction(clip)

			action.setLoop(THREE.LoopOnce, 1)
			action.clampWhenFinished = true
			actions[clip.name] = action
		})

		const baseAnimation = getBaseAnimation()
		if (baseAnimation && actions[baseAnimation]) {
			actions[baseAnimation].setLoop(THREE.LoopRepeat, Infinity)
			playAnimation(baseAnimation, true)
			setupRandomAnimationLoop()
		} else {
			debug(`Base animation "${baseAnimation}" not found`)

			const firstAnimationName = Object.keys(actions)[0]
			if (firstAnimationName && actions[firstAnimationName]) {
				actions[firstAnimationName].setLoop(THREE.LoopRepeat, Infinity)
				playAnimation(firstAnimationName, true)
			}
		}
	}

	function triggerDamageFlash() {
		damageFlashRemainingSeconds = DAMAGE_FLASH_DURATION_SECONDS
		damageFlashCooldownSeconds = DAMAGE_FLASH_DURATION_SECONDS + DAMAGE_FLASH_REPEAT_DELAY_SECONDS
		damageFlashIntensity = DAMAGE_FLASH_MAX_INTENSITY
	}

	function addClickImpulse() {
		clickImpulseEnergy = Math.min(
			CLICK_IMPULSE_MAX_ENERGY,
			clickImpulseEnergy + CLICK_IMPULSE_ENERGY_PER_CLICK,
		)

		if (clickImpulseEnergy >= CLICK_IMPULSE_MAX_ENERGY && damageFlashCooldownSeconds <= 0) {
			triggerDamageFlash()
		}
	}

	function updateClickImpulse(delta: number) {
		const energy = Math.max(0, clickImpulseEnergy - CLICK_IMPULSE_DECAY_PER_SECOND * delta)
		clickImpulseEnergy = energy

		if (energy <= 0) {
			clickImpulseOffsetX = 0
			clickImpulseRotationZ = 0
			clickImpulseScaleX = 1
			clickImpulseScaleY = 1
			return
		}

		const intensity = energy / CLICK_IMPULSE_MAX_ENERGY
		clickImpulsePhase += delta * (CLICK_IMPULSE_BASE_SPEED + energy * CLICK_IMPULSE_SPEED_BOOST)

		const shake = Math.sin(clickImpulsePhase) * intensity
		const squash = Math.abs(Math.sin(clickImpulsePhase * 1.7)) * intensity

		clickImpulseOffsetX = shake * CLICK_IMPULSE_OFFSET_X
		clickImpulseRotationZ = shake * CLICK_IMPULSE_ROTATION_Z
		clickImpulseScaleX = 1 + squash * CLICK_IMPULSE_SCALE_X
		clickImpulseScaleY = 1 - squash * CLICK_IMPULSE_SCALE_Y
	}

	function updateDamageFlash(delta: number) {
		damageFlashCooldownSeconds = Math.max(0, damageFlashCooldownSeconds - delta)

		if (damageFlashRemainingSeconds <= 0) {
			damageFlashIntensity = 0
			return
		}

		damageFlashRemainingSeconds = Math.max(0, damageFlashRemainingSeconds - delta)
		damageFlashIntensity =
			DAMAGE_FLASH_MAX_INTENSITY * (damageFlashRemainingSeconds / DAMAGE_FLASH_DURATION_SECONDS)
	}

	function playInteractAnimation() {
		if (actions[INTERACT_ANIMATION_NAME]) {
			playRandomAnimation(INTERACT_ANIMATION_NAME)
		}
	}

	function playClickInteraction() {
		addClickImpulse()
		playInteractAnimation()
	}

	function stopAnimations() {
		if (mixer) {
			mixer.stopAllAction()
		}
		currentAnimation = ''
	}

	function getAvailableAnimations(): string[] {
		return Object.keys(actions)
	}

	function cleanupAnimationState(root: THREE.Object3D | null) {
		clearRandomAnimationTimer()

		const currentMixer = mixer
		if (currentMixer) {
			clearAnimationFinishedListeners(currentMixer)
			currentMixer.stopAllAction()

			if (root) {
				currentMixer.uncacheRoot(root)
			}
		}

		mixer = null
		actions = {}
		currentAnimation = ''
		lastRandomAnimation = ''
		damageFlashRemainingSeconds = 0
		damageFlashCooldownSeconds = 0
		damageFlashIntensity = 0
	}

	function setConfig(nextConfig: SkinPreviewAnimationConfig | undefined) {
		animationConfig = nextConfig
		clearRandomAnimationTimer()

		if (mixer && nextConfig?.baseAnimation && actions[nextConfig.baseAnimation]) {
			playAnimation(nextConfig.baseAnimation)
			setupRandomAnimationLoop()
		}
	}

	function updateAnimations(deltaSeconds?: number) {
		const delta = deltaSeconds ?? clock.getDelta()

		if (mixer) {
			mixer.update(delta)
		}

		updateClickImpulse(delta)
		updateDamageFlash(delta)
	}

	function getState(): SkinPreviewAnimationState {
		return {
			currentAnimation,
			clickImpulseOffsetX,
			clickImpulseRotationZ,
			clickImpulseScaleX,
			clickImpulseScaleY,
			damageFlashIntensity,
		}
	}

	return {
		getState,
		setConfig,
		initializeAnimations,
		playAnimation,
		playClickInteraction,
		stopAnimations,
		getAvailableAnimations,
		cleanupAnimationState,
		updateAnimations,
	}
}
