import { isoString, nowMillis } from '../../utils/clock.ts'
import * as THREE from 'three'

import { useDebugLogger } from '../debug-logger.ts'
import type {
	SkinPreviewBounds,
	SkinPreviewFitLock,
	SkinPreviewFitPadding,
	SkinPreviewFraming,
	SkinPreviewTuple,
} from './types.ts'

const debug = useDebugLogger('SkinPreviewFit')

const FRAMING_PRESETS = {
	page: {
		fov: 35,
		zoom: 0.96,
		padding: { top: 0.2, right: 0.14, bottom: 0.3, left: 0.14 },
	},
	modal: {
		fov: 35,
		zoom: 1,
		padding: { top: 0.1, right: 0.1, bottom: 0.18, left: 0.1 },
	},
} satisfies Record<
	SkinPreviewFraming,
	{ fov: number; zoom: number; padding: SkinPreviewFitPadding }
>

const PREVIEW_CONTROLS_FOOT_OFFSET = 64
const SUBTITLE_CONTROLS_OFFSET = 48
const NAMETAG_HEAD_OFFSET = 16

const MODEL_ROTATION_AXIS = new THREE.Vector3(0, 1, 0)

function cloneModelTuple(tuple: SkinPreviewTuple): SkinPreviewTuple {
	return [tuple[0], tuple[1], tuple[2]]
}

function cloneBounds(bounds: SkinPreviewBounds): SkinPreviewBounds {
	return {
		min: cloneModelTuple(bounds.min),
		max: cloneModelTuple(bounds.max),
	}
}

export interface SkinPreviewFitInputs {
	readonly containerSize: { readonly width: number; readonly height: number }
	readonly fit?: boolean | undefined
	readonly lockFit?: boolean | undefined
	readonly framing?: SkinPreviewFraming | undefined
	readonly fitZoom?: number | undefined
	readonly fitPadding?: Partial<SkinPreviewFitPadding> | undefined
	readonly scale?: number | undefined
	readonly fov?: number | undefined
	readonly modelRotation: number
	readonly nametag?: string | undefined
	readonly hasSubtitle: boolean
	readonly hasNametagBadge: boolean
	readonly subtitleWrapped: boolean
	readonly modelCenter: SkinPreviewTuple
	readonly modelSize: SkinPreviewTuple
	readonly visibleBounds: SkinPreviewBounds
	readonly isModelLoaded: boolean
}

export interface SkinPreviewCameraConfig {
	readonly fov: number
	readonly position: SkinPreviewTuple
	readonly target: SkinPreviewTuple
}

export interface SkinPreviewPositionStyle {
	readonly top?: string
	readonly bottom?: string
}

export interface SkinPreviewProjectedBounds {
	readonly top: number
	readonly bottom: number
}

export interface SkinPreviewFitResult {
	readonly fitEnabled: boolean
	readonly currentFraming: SkinPreviewFraming
	readonly lockFitEnabled: boolean
	readonly legacyScale: number
	readonly hasUsableFitSize: boolean
	readonly hasResolvedFit: boolean
	readonly resolvedFitPadding: SkinPreviewFitPadding
	readonly fitContainerSize: { readonly width: number; readonly height: number }
	readonly fitModelCenter: SkinPreviewTuple
	readonly fitModelSize: SkinPreviewTuple
	readonly fitModelRotation: number
	readonly fitVisibleBounds: SkinPreviewBounds
	readonly fitResolvedPadding: SkinPreviewFitPadding
	readonly modelOffset: SkinPreviewTuple
	readonly modelGroupPosition: SkinPreviewTuple
	readonly modelGroupScale: SkinPreviewTuple
	readonly cameraConfig: SkinPreviewCameraConfig
	readonly projectedVisibleBounds: SkinPreviewProjectedBounds | null
	readonly nametagTop: string
	readonly previewControlsPositionStyle: SkinPreviewPositionStyle
	readonly subtitlePositionStyle: SkinPreviewPositionStyle
	readonly spotlightPosition: SkinPreviewTuple
	readonly spotlightScale: SkinPreviewTuple
}

export function isSkinPreviewFitEnabled(
	inputs: Pick<SkinPreviewFitInputs, 'fit' | 'scale' | 'fov'>,
): boolean {
	if (inputs.fit !== undefined) return inputs.fit
	return inputs.scale === undefined && inputs.fov === undefined
}

export function resolveSkinPreviewFitPadding(
	inputs: Pick<
		SkinPreviewFitInputs,
		'framing' | 'hasNametagBadge' | 'nametag' | 'hasSubtitle' | 'fitPadding'
	>,
): SkinPreviewFitPadding {
	const currentFraming: SkinPreviewFraming = inputs.framing ?? 'page'
	const preset = FRAMING_PRESETS[currentFraming].padding

	return {
		top: Math.max(preset.top, inputs.hasNametagBadge ? 0.28 : inputs.nametag ? 0.2 : 0),
		right: preset.right,
		bottom: Math.max(preset.bottom, inputs.hasSubtitle ? 0.28 : preset.bottom),
		left: preset.left,
		...(inputs.fitPadding ?? {}),
	}
}

/**
 * Captures a fit lock once the model is loaded and the container has a usable size, preventing
 * camera/overlay jitter during interactive rotation.
 */
export function createSkinPreviewFitLock(
	inputs: SkinPreviewFitInputs,
	currentLock: SkinPreviewFitLock | null,
): SkinPreviewFitLock | null {
	const fitEnabled = isSkinPreviewFitEnabled(inputs)
	const currentFraming: SkinPreviewFraming = inputs.framing ?? 'page'
	const lockFitEnabled = currentFraming === 'page' || (inputs.lockFit ?? true)

	if (!fitEnabled || !lockFitEnabled || currentLock || !inputs.isModelLoaded) {
		return currentLock
	}

	const { width, height } = inputs.containerSize
	if (width <= 1 || height <= 1) return currentLock

	return {
		containerSize: { width, height },
		modelCenter: cloneModelTuple(inputs.modelCenter),
		modelSize: cloneModelTuple(inputs.modelSize),
		padding: { ...resolveSkinPreviewFitPadding(inputs) },
		rotation: inputs.modelRotation,
		visibleBounds: cloneBounds(inputs.visibleBounds),
	}
}

/** Clears the current lock and immediately re-locks if fit inputs are ready. */
export function resetSkinPreviewFitLock(inputs: SkinPreviewFitInputs): SkinPreviewFitLock | null {
	const fitEnabled = isSkinPreviewFitEnabled(inputs)
	const currentFraming: SkinPreviewFraming = inputs.framing ?? 'page'
	const lockFitEnabled = currentFraming === 'page' || (inputs.lockFit ?? true)
	if (!fitEnabled || !lockFitEnabled) return null
	return createSkinPreviewFitLock(inputs, null)
}

/** Pure camera framing and overlay placement math for the 3D skin preview (`useSkinPreviewFit`). */
export function computeSkinPreviewFit(
	inputs: SkinPreviewFitInputs,
	fitLock: SkinPreviewFitLock | null,
): SkinPreviewFitResult {
	const fitEnabled = isSkinPreviewFitEnabled(inputs)
	const currentFraming: SkinPreviewFraming = inputs.framing ?? 'page'
	const lockFitEnabled = currentFraming === 'page' || (inputs.lockFit ?? true)
	const legacyScale = inputs.scale ?? 1
	const legacyFov = inputs.fov ?? 40

	const hasUsableFitSize = inputs.containerSize.width > 1 && inputs.containerSize.height > 1
	const hasResolvedFit = !fitEnabled || (lockFitEnabled ? fitLock !== null : hasUsableFitSize)

	const fitContainerSize = lockFitEnabled
		? (fitLock?.containerSize ?? inputs.containerSize)
		: inputs.containerSize
	const fitModelCenter = lockFitEnabled
		? (fitLock?.modelCenter ?? inputs.modelCenter)
		: inputs.modelCenter
	const fitModelSize = lockFitEnabled ? (fitLock?.modelSize ?? inputs.modelSize) : inputs.modelSize
	const fitModelRotation = lockFitEnabled
		? (fitLock?.rotation ?? inputs.modelRotation)
		: inputs.modelRotation
	const fitVisibleBounds = lockFitEnabled
		? (fitLock?.visibleBounds ?? inputs.visibleBounds)
		: inputs.visibleBounds

	const resolvedFitPadding = resolveSkinPreviewFitPadding(inputs)
	const fitResolvedPadding = lockFitEnabled
		? (fitLock?.padding ?? resolvedFitPadding)
		: resolvedFitPadding

	const modelOffset: SkinPreviewTuple = fitEnabled
		? [-fitModelCenter[0], -fitModelCenter[1], -fitModelCenter[2]]
		: [0, 0, 0]

	const modelGroupPosition: SkinPreviewTuple = fitEnabled
		? [0, 0, 0]
		: [0, -0.05 * legacyScale, 1.95]

	const resolvedLegacyScale = 0.8 * legacyScale
	const modelGroupScale: SkinPreviewTuple = fitEnabled
		? [1, 1, 1]
		: [resolvedLegacyScale, resolvedLegacyScale, resolvedLegacyScale]

	const cameraConfig: SkinPreviewCameraConfig = fitEnabled
		? (() => {
				const width = Math.max(fitContainerSize.width, 1)
				const height = Math.max(fitContainerSize.height, 1)
				const aspect = width / height
				const preset = FRAMING_PRESETS[currentFraming]
				const padding = fitResolvedPadding

				const usableWidth = Math.max(width * (1 - padding.left - padding.right), 1)
				const usableHeight = Math.max(height * (1 - padding.top - padding.bottom), 1)

				const [sizeX, sizeY, sizeZ] = fitModelSize
				const halfWidth = Math.sqrt((sizeX / 2) ** 2 + (sizeZ / 2) ** 2)
				const halfHeight = sizeY / 2

				const resolvedFov = inputs.fov ?? preset.fov
				const verticalFov = THREE.MathUtils.degToRad(resolvedFov)
				const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect)

				const paddedHalfWidth = halfWidth * (width / usableWidth)
				const paddedHalfHeight = halfHeight * (height / usableHeight)
				const zoom = Math.max((inputs.fitZoom ?? 1) * preset.zoom, 0.01)

				const distance =
					Math.max(
						paddedHalfHeight / Math.tan(verticalFov / 2),
						paddedHalfWidth / Math.tan(horizontalFov / 2),
					) / zoom

				const visibleHalfHeight = distance * Math.tan(verticalFov / 2)
				const targetY = -(padding.bottom - padding.top) * visibleHalfHeight

				return {
					fov: resolvedFov,
					position: [0, targetY, -distance],
					target: [0, targetY, 0],
				}
			})()
		: {
				fov: legacyFov,
				position: [0, 1.5, -3.25],
				target: inputs.modelCenter,
			}

	const projectedVisibleBounds: SkinPreviewProjectedBounds | null = fitEnabled
		? (() => {
				const width = Math.max(inputs.containerSize.width, 1)
				const height = Math.max(inputs.containerSize.height, 1)
				const { fov: resolvedFov, position, target } = cameraConfig
				const camera = new THREE.PerspectiveCamera(resolvedFov, width / height, 0.1, 1000)
				camera.position.set(...position)
				camera.lookAt(...target)
				camera.updateProjectionMatrix()
				camera.updateMatrixWorld(true)

				const [offsetX, offsetY, offsetZ] = modelOffset
				let top = Number.POSITIVE_INFINITY
				let bottom = Number.NEGATIVE_INFINITY

				for (const x of [fitVisibleBounds.min[0], fitVisibleBounds.max[0]]) {
					for (const y of [fitVisibleBounds.min[1], fitVisibleBounds.max[1]]) {
						for (const z of [fitVisibleBounds.min[2], fitVisibleBounds.max[2]]) {
							const point = new THREE.Vector3(x + offsetX, y + offsetY, z + offsetZ)
							point.applyAxisAngle(MODEL_ROTATION_AXIS, fitModelRotation)
							point.project(camera)

							const screenY = ((1 - point.y) / 2) * height
							top = Math.min(top, screenY)
							bottom = Math.max(bottom, screenY)
						}
					}
				}

				return { bottom, top }
			})()
		: null

	const modelFeetTop = projectedVisibleBounds?.bottom ?? null
	const previewControlsTop =
		modelFeetTop === null ? null : modelFeetTop + PREVIEW_CONTROLS_FOOT_OFFSET

	const previewControlsPositionStyle: SkinPreviewPositionStyle =
		!fitEnabled || currentFraming !== 'page' || previewControlsTop === null
			? { bottom: currentFraming === 'modal' ? '6%' : 'calc(15% + 64px)' }
			: { top: `${previewControlsTop}px` }

	const subtitlePositionStyle: SkinPreviewPositionStyle =
		!fitEnabled || currentFraming !== 'page' || previewControlsTop === null
			? {
					bottom:
						currentFraming === 'modal' ? '6%' : inputs.subtitleWrapped ? 'calc(15% - 32px)' : '15%',
				}
			: { top: `${previewControlsTop + SUBTITLE_CONTROLS_OFFSET}px` }

	const nametagTop = !fitEnabled
		? '18%'
		: projectedVisibleBounds === null
			? '18%'
			: `${projectedVisibleBounds.top - NAMETAG_HEAD_OFFSET}px`

	const spotlightY = !fitEnabled ? -0.1 * legacyScale : -fitModelSize[1] / 2 - 0.02
	const spotlightPosition: SkinPreviewTuple = [0, spotlightY, fitEnabled ? 0 : 2]

	const spotlightScale: SkinPreviewTuple = !fitEnabled
		? (() => {
				const resolved = 0.75 * legacyScale
				return [resolved, resolved, resolved]
			})()
		: (() => {
				const [sizeX, , sizeZ] = fitModelSize
				const radius = Math.max(sizeX, sizeZ, 1) * 0.8
				return [radius, radius, radius]
			})()

	return {
		fitEnabled,
		currentFraming,
		lockFitEnabled,
		legacyScale,
		hasUsableFitSize,
		hasResolvedFit,
		resolvedFitPadding,
		fitContainerSize,
		fitModelCenter,
		fitModelSize,
		fitModelRotation,
		fitVisibleBounds,
		fitResolvedPadding,
		modelOffset,
		modelGroupPosition,
		modelGroupScale,
		cameraConfig,
		projectedVisibleBounds,
		nametagTop,
		previewControlsPositionStyle,
		subtitlePositionStyle,
		spotlightPosition,
		spotlightScale,
	}
}

type SkinPreviewDebugEntry = Record<string, unknown>

type SkinPreviewDebugWindow = Window & {
	__SKIN_PREVIEW_DEBUG__?: SkinPreviewDebugEntry[]
}

function serializeRect(rect: DOMRect) {
	return {
		bottom: rect.bottom,
		height: rect.height,
		left: rect.left,
		right: rect.right,
		top: rect.top,
		width: rect.width,
		x: rect.x,
		y: rect.y,
	}
}

function serializeElement(element: Element | null) {
	if (!(element instanceof HTMLElement)) return null

	const style = window.getComputedStyle(element)
	return {
		rect: serializeRect(element.getBoundingClientRect()),
		style: {
			bottom: style.bottom,
			height: style.height,
			left: style.left,
			position: style.position,
			top: style.top,
			transform: style.transform,
			width: style.width,
		},
	}
}

function getVisibleMeshDebugBounds(root: THREE.Object3D | null) {
	if (!root) return []

	root.updateWorldMatrix(true, true)
	const entries: SkinPreviewDebugEntry[] = []

	root.traverse((object) => {
		const mesh = object as THREE.Mesh
		if (!mesh.isMesh || !mesh.geometry || mesh.visible === false) return

		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
		if (materials.length && materials.every((material) => material.visible === false)) return

		if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
		if (!mesh.geometry.boundingBox) return

		const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)
		entries.push({
			materials: materials.map((material) => ({
				name: material.name,
				side: material.side,
				visible: material.visible,
			})),
			max: box.max.toArray(),
			min: box.min.toArray(),
			name: mesh.name,
			parent: mesh.parent?.name,
			uuid: mesh.uuid,
		})
	})

	return entries
}

export function captureSkinPreviewDebugSnapshot({
	container,
	scene,
	inputs,
	fitLock,
	result,
	reasons,
}: {
	readonly container: HTMLElement | null
	readonly scene: THREE.Object3D | null
	readonly inputs: SkinPreviewFitInputs
	readonly fitLock: SkinPreviewFitLock | null
	readonly result: SkinPreviewFitResult
	readonly reasons: ReadonlyArray<string>
}): void {
	if (typeof window === 'undefined') return

	const canvas = container?.querySelector('canvas') ?? null
	const debugWindow = window as SkinPreviewDebugWindow
	const entries = (debugWindow.__SKIN_PREVIEW_DEBUG__ ??= [])
	const snapshot = JSON.parse(
		JSON.stringify({
			camera: result.cameraConfig,
			currentInputs: {
				isModelLoaded: inputs.isModelLoaded,
				modelCenter: inputs.modelCenter,
				modelSize: inputs.modelSize,
				padding: result.resolvedFitPadding,
				rotation: inputs.modelRotation,
				visibleBounds: inputs.visibleBounds,
			},
			dom: {
				canvas: {
					...serializeElement(canvas),
					bufferHeight: canvas instanceof HTMLCanvasElement ? canvas.height : null,
					bufferWidth: canvas instanceof HTMLCanvasElement ? canvas.width : null,
				},
				container: serializeElement(container),
				controls: serializeElement(
					container?.querySelector('[data-skin-preview-debug="controls"]') ?? null,
				),
				nametag: serializeElement(
					container?.querySelector('[data-skin-preview-debug="nametag"]') ?? null,
				),
				subtitle: serializeElement(
					container?.querySelector('[data-skin-preview-debug="subtitle"]') ?? null,
				),
			},
			effectiveFit: {
				containerSize: result.fitContainerSize,
				modelCenter: result.fitModelCenter,
				modelOffset: result.modelOffset,
				modelSize: result.fitModelSize,
				padding: result.fitResolvedPadding,
				rotation: result.fitModelRotation,
				visibleBounds: result.fitVisibleBounds,
			},
			fitEnabled: result.fitEnabled,
			fitLock,
			lockFitEnabled: result.lockFitEnabled,
			meshBounds: getVisibleMeshDebugBounds(scene),
			overlayCalculations: {
				nametagTop: result.nametagTop,
				previewControlsPositionStyle: result.previewControlsPositionStyle,
				projectedVisibleBounds: result.projectedVisibleBounds,
				subtitlePositionStyle: result.subtitlePositionStyle,
			},
			reasons,
			timestamp: isoString(nowMillis()),
			window: {
				devicePixelRatio: window.devicePixelRatio,
				innerHeight: window.innerHeight,
				innerWidth: window.innerWidth,
			},
		}),
	) as SkinPreviewDebugEntry

	entries.push(snapshot)
	if (entries.length > 100) entries.splice(0, entries.length - 100)
	debug(snapshot)
}
