/// <reference types="vite/client" />
import type { Skin } from '@amberite/contracts/skins'
import { createSkinPreviewScene } from '@amberite/ui/components/skin/skin-preview-scene'
import ClassicPlayerModel from '@modrinth/assets/models/classic-player.gltf?url'
import SlimPlayerModel from '@modrinth/assets/models/slim-player.gltf?url'
import * as THREE from 'three'

// The desktop host's `render_preview` in `apps/desktop/src/skins/minecraft_skins/rendering.rs`,
// drawn with WebGL in place of its rasterizer: the same size, placement, camera and lights.
const [WIDTH, HEIGHT] = [360, 504]

let renderer: THREE.WebGLRenderer | undefined
// One preview at a time, on one WebGL context: a page of tiles would run out of contexts.
let queue: Promise<unknown> = Promise.resolve()

/** A loaded player model per arm style, kept so each tile only swaps the texture. */
const models = new Map<boolean, ReturnType<typeof loadedModel>>()

/** A player model that says when its texture is on, after each change of texture. */
function loadedModel(slim: boolean) {
	let ready = (): void => {}
	let textureSrc: string | undefined
	const scene = createSkinPreviewScene({
		initializeAnimations: () => {},
		cleanupAnimationState: () => {},
		onInfo: (info) => {
			if (info.isModelLoaded && info.isTextureLoaded) ready()
		},
	})
	return (texture: string, capeTexture: string | null) => {
		const { promise, resolve } = Promise.withResolvers<void>()
		ready = resolve
		const unchanged = texture === textureSrc
		textureSrc = texture
		scene.update({
			modelSrc: slim ? SlimPlayerModel : ClassicPlayerModel,
			textureSrc: texture,
			slim,
			capeSrc: capeTexture ?? undefined,
			earsEnabled: false,
		})
		if (unchanged) resolve()
		return promise.then(() => scene.getScene())
	}
}

/** A tile's picture of `skin`, as the host renders it: a PNG of the whole body from the front. */
export const renderSkinPreview = (skin: Skin, capeTexture: string | null) => {
	const next = queue.then(() => render(skin, capeTexture))
	queue = next.catch(() => undefined)
	return next
}

async function render(skin: Skin, capeTexture: string | null) {
	renderer ??= new THREE.WebGLRenderer({
		canvas: Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT }),
		alpha: true,
		antialias: true,
		preserveDrawingBuffer: true,
	})
	renderer.outputColorSpace = THREE.SRGBColorSpace
	renderer.toneMapping = THREE.NoToneMapping

	const slim = skin.variant === 'SLIM'
	const load = models.get(slim) ?? loadedModel(slim)
	models.set(slim, load)
	const model = await load(skin.texture, capeTexture)
	if (model === null) throw new Error('The player model did not load.')

	const placement = new THREE.Group()
	placement.position.set(0, 0.3, 1.95)
	placement.scale.setScalar(0.8)
	placement.add(model)
	const root = new THREE.Scene()
	const light = new THREE.DirectionalLight(0xffffff, 1.2)
	light.position.set(2, 4, 3)
	root.add(placement, new THREE.AmbientLight(0xffffff, 2), light)
	root.updateMatrixWorld(true)

	const head = model.getObjectByName('Head')?.getWorldPosition(new THREE.Vector3())
	const camera = new THREE.PerspectiveCamera(20, WIDTH / HEIGHT, 0.4, 1000)
	camera.position.set(-1.3, 1.0, 6.3)
	camera.lookAt((head ?? new THREE.Vector3(0, 1.5, 0)).sub(new THREE.Vector3(0, 0.3, 0)))

	renderer.setSize(WIDTH, HEIGHT, false)
	renderer.clear()
	renderer.render(root, camera)
	// The model goes back to its cache, out of this frame's scene.
	placement.remove(model)
	const blob = await new Promise<Blob | null>((done) => renderer?.domElement.toBlob(done))
	if (blob === null) throw new Error('The preview could not be read back.')
	return new Uint8Array(await blob.arrayBuffer())
}
