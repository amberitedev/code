import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Mount } from 'effect/ui'
import * as THREE from 'three'

import type { SkinPreviewTuple } from '../../composables/skin-rendering/types.ts'
import { createRadialSpotlightShader } from './skin-preview-shader.ts'

const MIN_PIXEL_RATIO = 1
const MAX_PIXEL_RATIO = 1.5

export interface SkinPreviewCameraConfig {
	readonly fov: number
	readonly position: SkinPreviewTuple
	readonly target: SkinPreviewTuple
}

export interface SkinPreviewRendererState {
	readonly scene: THREE.Object3D | null
	readonly cameraConfig: SkinPreviewCameraConfig
	readonly modelGroupRotation: SkinPreviewTuple
	readonly modelGroupPosition: SkinPreviewTuple
	readonly modelGroupScale: SkinPreviewTuple
	readonly modelOffset: SkinPreviewTuple
	readonly spotlightPosition: SkinPreviewTuple
	readonly spotlightScale: SkinPreviewTuple
	readonly onBeforeRender: () => void
}

export interface SkinPreviewRendererHandle {
	readonly renderFrame: () => void
	readonly dispose: () => void
}

function getOwnerWindow(element: HTMLElement) {
	return element.ownerDocument.defaultView ?? window
}

/**
 * Imperative Three.js WebGL renderer for the 3D skin preview canvas.
 * Call `dispose()` when the canvas unmounts.
 */
export function createSkinPreviewRenderer(
	canvas: HTMLCanvasElement,
	getState: () => SkinPreviewRendererState,
): SkinPreviewRendererHandle {
	const root = new THREE.Scene()
	const camera = new THREE.PerspectiveCamera()
	const modelGroup = new THREE.Group()
	const modelOffsetGroup = new THREE.Group()
	const spotlight = new THREE.Mesh(
		new THREE.CircleGeometry(1, 128),
		new THREE.ShaderMaterial(createRadialSpotlightShader()),
	)
	const directionalLight = new THREE.DirectionalLight(0xffffff, 1.2)
	const drawingBufferSize = new THREE.Vector2()

	spotlight.rotation.x = -Math.PI / 2
	directionalLight.position.set(-3, 4, -2)
	modelGroup.add(modelOffsetGroup)
	root.add(modelGroup, spotlight, camera, new THREE.AmbientLight(0xffffff, 2), directionalLight)

	let renderer: THREE.WebGLRenderer | null = new THREE.WebGLRenderer({
		canvas,
		alpha: true,
		antialias: true,
	})
	renderer.outputColorSpace = THREE.SRGBColorSpace
	renderer.toneMapping = THREE.NoToneMapping
	renderer.toneMappingExposure = 10

	let mountedModel: THREE.Object3D | null = null
	let canvasSize = { width: 0, height: 0 }
	let frameWindow: Window | null = null
	let frameHandle: number | null = null

	function syncDrawingBuffer(activeRenderer: THREE.WebGLRenderer) {
		const pixelRatio = THREE.MathUtils.clamp(
			getOwnerWindow(canvas).devicePixelRatio,
			MIN_PIXEL_RATIO,
			MAX_PIXEL_RATIO,
		)
		if (pixelRatio !== activeRenderer.getPixelRatio()) {
			activeRenderer.setPixelRatio(pixelRatio)
		}

		const { x: width, y: height } = activeRenderer.getSize(drawingBufferSize)
		if (width !== canvasSize.width || height !== canvasSize.height) {
			activeRenderer.setSize(canvasSize.width, canvasSize.height, false)
			camera.aspect = canvasSize.width / canvasSize.height
		}
	}

	function syncSceneGraph() {
		const state = getState()
		const model = state.scene
		if (model !== mountedModel) {
			if (mountedModel) modelOffsetGroup.remove(mountedModel)
			if (model) modelOffsetGroup.add(model)
			mountedModel = model
		}

		modelGroup.rotation.set(...state.modelGroupRotation)
		modelGroup.position.set(...state.modelGroupPosition)
		modelGroup.scale.set(...state.modelGroupScale)
		modelOffsetGroup.position.set(...state.modelOffset)
		spotlight.position.set(...state.spotlightPosition)
		spotlight.scale.set(...state.spotlightScale)

		const { fov, position, target } = state.cameraConfig
		camera.fov = fov
		camera.position.set(...position)
		camera.lookAt(...target)
		camera.updateProjectionMatrix()
	}

	function renderFrame() {
		if (!renderer || canvasSize.width === 0 || canvasSize.height === 0) return

		syncDrawingBuffer(renderer)
		syncSceneGraph()
		renderer.render(root, camera)
	}

	function requestFrame() {
		if (!renderer) return
		frameWindow = getOwnerWindow(canvas)
		frameHandle = frameWindow.requestAnimationFrame(() => {
			if (!renderer) return
			getState().onBeforeRender()
			renderFrame()
			requestFrame()
		})
	}

	const resizeObserver = new ResizeObserver(([entry]) => {
		if (!entry) return
		canvasSize = { width: entry.contentRect.width, height: entry.contentRect.height }
		renderFrame()
	})
	resizeObserver.observe(canvas)
	requestFrame()

	return {
		renderFrame,
		dispose() {
			if (frameHandle !== null) {
				frameWindow?.cancelAnimationFrame(frameHandle)
				frameHandle = null
			}
			resizeObserver.disconnect()

			if (mountedModel) modelOffsetGroup.remove(mountedModel)
			mountedModel = null
			spotlight.geometry.dispose()
			spotlight.material.dispose()

			renderer?.dispose()
			renderer?.forceContextLoss()
			renderer = null
		},
	}
}

const StateGetter = Schema.declare(
	(input: unknown): input is () => SkinPreviewRendererState => typeof input === 'function',
)

/** Mount wrapper around `createSkinPreviewRenderer` for an Effect UI `<canvas>`. */
export const SkinPreviewRendererMount = Mount.make(
	'SkinPreviewRenderer',
	{ args: { getState: StateGetter } },
	(canvas: HTMLCanvasElement, first, changes) =>
		Effect.gen(function* () {
			let current = first.getState
			const handle = yield* Effect.acquireRelease(
				Effect.sync(() => createSkinPreviewRenderer(canvas, () => current())),
				(instance) => Effect.sync(() => instance.dispose()),
			)
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					current = next.getState
					handle.renderFrame()
				}),
			)
			return Component.noop
		}),
)
