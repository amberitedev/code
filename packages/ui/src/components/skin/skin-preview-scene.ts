import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'

import type {
	SkinEarsData,
	SkinEarsLoader,
	SkinPreviewBounds,
	SkinPreviewTuple,
} from '../../composables/skin-rendering/types.ts'
import {
	applyEarsMod,
	isEarsModFeature,
	removeEarsMod,
} from '../../composables/skin-rendering/use-ears-mod-features.ts'
import {
	applyCapeTexture,
	applyTexture,
	createTransparentTexture,
	loadTexture,
} from '../../utils/webgl/skin-rendering.ts'

const SKIN_LAYER_DEPTH_BIAS = -1

export interface SkinPreviewSceneInputs {
	readonly modelSrc: string
	readonly textureSrc: string
	readonly earsTextureSrc?: string | undefined
	readonly earsLoader?: SkinEarsLoader | undefined
	readonly slim: boolean
	readonly capeSrc?: string | undefined
	readonly earsEnabled: boolean
}

/** What the loaded model measures, for the fit. */
export interface SkinPreviewSceneInfo {
	readonly modelCenter: SkinPreviewTuple
	readonly modelSize: SkinPreviewTuple
	readonly visibleBounds: SkinPreviewBounds
	readonly isModelLoaded: boolean
	readonly isTextureLoaded: boolean
	readonly hasEarsFeatures: boolean
}

function configureSkinPreviewMesh(mesh: THREE.Mesh) {
	const isSkinLayer = mesh.name.endsWith('_Layer')
	mesh.renderOrder = 0

	const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
	materials.forEach((material) => {
		if (!(material instanceof THREE.MeshStandardMaterial) || material.name === 'cape') return

		material.transparent = isSkinLayer
		material.alphaTest = 0.1
		material.depthTest = true
		material.depthWrite = true
		material.polygonOffset = isSkinLayer
		material.polygonOffsetFactor = isSkinLayer ? SKIN_LAYER_DEPTH_BIAS : 0
		material.polygonOffsetUnits = isSkinLayer ? SKIN_LAYER_DEPTH_BIAS : 0
		material.needsUpdate = true
	})
}

function cloneSceneForRenderer(source: THREE.Object3D) {
	const cloned = cloneSkeleton(source)

	cloned.traverse((object) => {
		const mesh = object as THREE.Mesh
		if (!mesh.isMesh || !mesh.material) return

		mesh.material = Array.isArray(mesh.material)
			? mesh.material.map((material) => material.clone())
			: mesh.material.clone()

		configureSkinPreviewMesh(mesh)
	})

	return cloned
}

function disposeScene(root: THREE.Object3D | null) {
	if (!root) return

	const resources = new Set<THREE.BufferGeometry | THREE.Material>()

	root.traverse((object) => {
		const mesh = object as THREE.Mesh
		if (!mesh.isMesh) return

		if (mesh.geometry) resources.add(mesh.geometry)
		if (!mesh.material) return

		const meshMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
		meshMaterials.forEach((material) => resources.add(material))
	})

	resources.forEach((resource) => resource.dispose())
}

function getMappedTextures(root: THREE.Object3D | null) {
	const textures = new Set<THREE.Texture>()

	root?.traverse((object) => {
		const mesh = object as THREE.Mesh
		if (!mesh.isMesh || !mesh.material) return

		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
		materials.forEach((material) => {
			const map = (material as THREE.MeshStandardMaterial).map
			if (map) textures.add(map)
		})
	})

	return textures
}

function getVisibleMeshBox(
	root: THREE.Object3D,
	includeMesh: (mesh: THREE.Mesh) => boolean = () => true,
): THREE.Box3 | null {
	root.updateWorldMatrix(true, true)

	const result = new THREE.Box3()
	const meshBox = new THREE.Box3()
	const rootParentInverse = new THREE.Matrix4()
	const meshToRootParent = new THREE.Matrix4()
	let found = false

	if (root.parent) {
		rootParentInverse.copy(root.parent.matrixWorld).invert()
	}

	root.traverse((object) => {
		const mesh = object as THREE.Mesh
		if (!mesh.isMesh || !mesh.geometry || mesh.visible === false || !includeMesh(mesh)) return

		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
		if (materials.length && materials.every((material) => material.visible === false)) return

		if (!mesh.geometry.boundingBox) {
			mesh.geometry.computeBoundingBox()
		}

		if (!mesh.geometry.boundingBox) return

		meshToRootParent.multiplyMatrices(rootParentInverse, mesh.matrixWorld)
		meshBox.copy(mesh.geometry.boundingBox).applyMatrix4(meshToRootParent)
		result.union(meshBox)
		found = true
	})

	return found && !result.isEmpty() ? result.clone() : null
}

function isPlayerMesh(mesh: THREE.Mesh) {
	if (isEarsModFeature(mesh)) return false

	const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
	return materials.some((material) => material.name !== 'cape')
}

const EMPTY_INFO: SkinPreviewSceneInfo = {
	modelCenter: [0, 1, 0],
	modelSize: [1, 2, 1],
	visibleBounds: { min: [-0.5, 0, -0.5], max: [0.5, 2, 0.5] },
	isModelLoaded: false,
	isTextureLoaded: false,
	hasEarsFeatures: false,
}

/**
 * Loads the player model and the skin, cape and Ears textures into one `THREE.Object3D`, and
 * reports what it measures through `onInfo` (the old `useSkinPreviewScene`). `update` takes the
 * latest inputs and reloads what changed; `dispose` frees everything.
 */
export function createSkinPreviewScene({
	initializeAnimations,
	cleanupAnimationState,
	onInfo,
}: {
	readonly initializeAnimations: (root: THREE.Object3D, clips: THREE.AnimationClip[]) => void
	readonly cleanupAnimationState: (root: THREE.Object3D | null) => void
	readonly onInfo: (info: SkinPreviewSceneInfo) => void
}) {
	let scene: THREE.Object3D | null = null
	let inputs: SkinPreviewSceneInputs | null = null
	let lastCapeSrc: string | undefined
	let loadedModelSrc: string | undefined
	let loadedTextureSrc: string | undefined
	let loadedEarsKey: string | undefined
	let loadedCapeSrc: string | undefined
	let texture: THREE.Texture | null = null
	let earsData: SkinEarsData | null = null
	let capeTexture: THREE.Texture | null = null
	const transparentTexture = createTransparentTexture()
	const retiredTextures = new Set<THREE.Texture>()
	let info = EMPTY_INFO
	let modelLoadVersion = 0
	let textureLoadVersion = 0
	let earsLoadVersion = 0
	let capeLoadVersion = 0
	let disposed = false

	function publish(next: Partial<SkinPreviewSceneInfo>) {
		info = { ...info, ...next }
		onInfo(info)
	}

	function getEarsKey() {
		const src = inputs?.earsTextureSrc
		return src && inputs?.earsLoader ? `${inputs.slim}:${src}` : undefined
	}

	function applyTextureToLoadedModel() {
		if (
			!scene ||
			!texture ||
			!inputs ||
			loadedModelSrc !== inputs.modelSrc ||
			loadedTextureSrc !== inputs.textureSrc
		) {
			return
		}

		applyTexture(scene, texture)
		const ears = loadedEarsKey === getEarsKey() ? earsData : null
		publish({ hasEarsFeatures: ears !== null })
		if (ears && inputs.earsEnabled) {
			applyEarsMod(scene, ears)
		} else {
			removeEarsMod(scene)
		}
	}

	function applyCapeTextureToLoadedModel() {
		if (!scene || !inputs || loadedModelSrc !== inputs.modelSrc) return

		applyCapeTexture(
			scene,
			loadedCapeSrc === inputs.capeSrc ? capeTexture : null,
			transparentTexture,
		)
	}

	function updateModelInfo() {
		const box = scene ? getVisibleMeshBox(scene) : null
		const playerBox = scene ? getVisibleMeshBox(scene, isPlayerMesh) : null

		if (!box) {
			publish({
				modelCenter: EMPTY_INFO.modelCenter,
				modelSize: EMPTY_INFO.modelSize,
				visibleBounds: EMPTY_INFO.visibleBounds,
			})
			return
		}

		const center = new THREE.Vector3()
		const playerCenter = new THREE.Vector3()
		const rotationCenterBox = playerBox ?? box

		box.getCenter(center)
		rotationCenterBox.getCenter(playerCenter)

		const halfWidth = Math.max(
			Math.abs(box.min.x - playerCenter.x),
			Math.abs(box.max.x - playerCenter.x),
		)
		const halfDepth = Math.max(
			Math.abs(box.min.z - playerCenter.z),
			Math.abs(box.max.z - playerCenter.z),
		)

		publish({
			modelCenter: [playerCenter.x, center.y, playerCenter.z],
			modelSize: [
				Math.max(halfWidth * 2, 0.001),
				Math.max(box.max.y - box.min.y, 0.001),
				Math.max(halfDepth * 2, 0.001),
			],
			visibleBounds: {
				min: [box.min.x, box.min.y, box.min.z],
				max: [box.max.x, box.max.y, box.max.z],
			},
		})
	}

	function disposeRetiredTextures() {
		if (retiredTextures.size === 0) return

		const mapped = getMappedTextures(scene)
		retiredTextures.forEach((retired) => {
			if (mapped.has(retired)) return

			retired.dispose()
			retiredTextures.delete(retired)
		})
	}

	async function loadAndApplyTexture(src: string) {
		if (!src) return null

		try {
			const loaded = await loadTexture(src)
			if (disposed) {
				loaded.dispose()
				return null
			}
			return loaded
		} catch (error) {
			console.error('Failed to load texture:', error)
			return null
		}
	}

	async function loadModel(src: string) {
		const version = ++modelLoadVersion

		try {
			publish({ isModelLoaded: false })
			const { scene: loadedScene, animations } = await new GLTFLoader().loadAsync(src)
			const clonedScene = cloneSceneForRenderer(loadedScene)
			if (disposed || version !== modelLoadVersion) {
				disposeScene(clonedScene)
				return
			}

			const previous = scene
			cleanupAnimationState(previous)
			removeEarsMod(previous)
			disposeScene(previous)
			scene = clonedScene
			loadedModelSrc = src

			applyTextureToLoadedModel()
			applyCapeTextureToLoadedModel()
			disposeRetiredTextures()

			if (animations.length > 0) initializeAnimations(clonedScene, animations)

			updateModelInfo()
			publish({ isModelLoaded: true })
		} catch (error) {
			console.error('Failed to load model:', error)
			if (!disposed && version === modelLoadVersion) publish({ isModelLoaded: false })
		}
	}

	async function loadTextureInput(src: string) {
		const version = ++textureLoadVersion

		publish({ isTextureLoaded: false, hasEarsFeatures: false })
		const loaded = await loadAndApplyTexture(src)
		if (disposed || version !== textureLoadVersion) {
			loaded?.dispose()
			return
		}

		if (texture) retiredTextures.add(texture)
		texture = loaded
		loadedTextureSrc = src
		applyTextureToLoadedModel()
		disposeRetiredTextures()
		updateModelInfo()
		publish({ isTextureLoaded: true })
	}

	async function loadCape(src: string | undefined) {
		if (src === lastCapeSrc) return

		const version = ++capeLoadVersion
		lastCapeSrc = src

		const loaded = src ? await loadAndApplyTexture(src) : null
		if (disposed || version !== capeLoadVersion) {
			loaded?.dispose()
			return
		}

		if (capeTexture) retiredTextures.add(capeTexture)
		capeTexture = loaded
		loadedCapeSrc = src
		applyCapeTextureToLoadedModel()
		disposeRetiredTextures()
		updateModelInfo()
	}

	async function loadEars() {
		const version = ++earsLoadVersion
		publish({ hasEarsFeatures: false })

		const key = getEarsKey()
		const src = inputs?.earsTextureSrc
		const load = inputs?.earsLoader
		let loaded: SkinEarsData | null = null
		if (key && src && load) {
			try {
				loaded = await load(src, inputs?.slim ?? false)
			} catch (error) {
				console.error('Failed to load Ears features:', error)
			}
		}
		if (disposed || version !== earsLoadVersion) return

		earsData = loaded
		loadedEarsKey = key
		applyTextureToLoadedModel()
		updateModelInfo()
	}

	/** Starts as the old `onBeforeMount` did: texture, then Ears, then the model, then the cape. */
	async function initialize(first: SkinPreviewSceneInputs) {
		try {
			publish({ isTextureLoaded: false })
			texture = await loadAndApplyTexture(first.textureSrc)
			loadedTextureSrc = first.textureSrc
			publish({ isTextureLoaded: true })

			await loadEars()
			await loadModel(first.modelSrc)

			if (inputs?.capeSrc) await loadCape(inputs.capeSrc)
		} catch (error) {
			console.error('Failed to initialize skin preview:', error)
		}
	}

	return {
		getScene: () => scene,
		/** Reloads whatever differs from the previous inputs. */
		update(next: SkinPreviewSceneInputs) {
			const previous = inputs
			inputs = next
			if (previous === null) {
				void initialize(next)
				return
			}
			if (next.modelSrc !== previous.modelSrc) void loadModel(next.modelSrc)
			if (next.textureSrc !== previous.textureSrc) void loadTextureInput(next.textureSrc)
			if (
				next.earsTextureSrc !== previous.earsTextureSrc ||
				next.earsLoader !== previous.earsLoader ||
				next.slim !== previous.slim
			) {
				void loadEars()
			}
			if (next.earsEnabled !== previous.earsEnabled) {
				applyTextureToLoadedModel()
				updateModelInfo()
			}
			if (next.capeSrc !== previous.capeSrc) void loadCape(next.capeSrc)
		},
		dispose() {
			disposed = true
			modelLoadVersion++
			textureLoadVersion++
			earsLoadVersion++
			capeLoadVersion++

			cleanupAnimationState(scene)
			removeEarsMod(scene)
			disposeScene(scene)
			scene = null
			transparentTexture.dispose()
			if (texture) retiredTextures.add(texture)
			if (capeTexture) retiredTextures.add(capeTexture)
			texture = null
			capeTexture = null
			disposeRetiredTextures()
		},
	}
}
