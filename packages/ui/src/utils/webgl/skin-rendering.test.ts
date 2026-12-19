import * as THREE from 'three'
import { expect, it } from 'vite-plus/test'

import { applyCapeTexture, applyTexture } from './skin-rendering.ts'

// A player model as the skin preview's GLTF has it: a body part, its outer layer, and a cape.
const model = () => {
	const root = new THREE.Group()
	const part = (name: string, material: string) => {
		const mesh = new THREE.Mesh(
			new THREE.BoxGeometry(),
			new THREE.MeshStandardMaterial({ name: material }),
		)
		mesh.name = name
		root.add(mesh)
		return mesh.material
	}
	return {
		root,
		head: part('Head', 'skin'),
		layer: part('Head_Layer', 'skin'),
		cape: part('Cape', 'cape'),
	}
}

it('a skin texture goes on every part but the cape, its outer layers two-sided', () => {
	const { root, head, layer, cape } = model()
	const skin = new THREE.Texture()
	applyTexture(root, skin)
	expect(head.map).toBe(skin)
	expect(head.side).toBe(THREE.FrontSide)
	expect(head.transparent).toBe(false)
	expect(layer.side).toBe(THREE.DoubleSide)
	expect(layer.transparent).toBe(true)
	expect(cape.map).toBeNull()
	for (const material of [head, layer]) {
		expect(material.alphaTest).toBe(0.1)
		expect(material.flatShading).toBe(true)
		expect(material.toneMapped).toBe(false)
		expect(material.metalness).toBe(0)
		expect(material.roughness).toBe(1)
	}
})

it('a cape texture shows the cape, and none hides it behind the transparent one', () => {
	const { root, head, cape } = model()
	const texture = new THREE.Texture()
	const transparent = new THREE.Texture()
	applyCapeTexture(root, texture)
	expect(cape.map).toBe(texture)
	expect(cape.visible).toBe(true)
	expect(cape.transparent).toBe(false)
	expect(head.map).toBeNull()

	applyCapeTexture(root, null, transparent)
	expect(cape.map).toBe(transparent)
	expect(cape.visible).toBe(false)
	expect(cape.transparent).toBe(true)
})
