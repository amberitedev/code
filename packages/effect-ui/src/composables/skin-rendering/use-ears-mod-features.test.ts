import * as THREE from 'three'
import { describe, expect, test } from 'vite-plus/test'

import type { SkinEarsData } from './types.ts'
import { applyEarsMod, isEarsModFeature, removeEarsMod } from './use-ears-mod-features.ts'

const ONE_PIXEL_RGBA = btoa(String.fromCharCode(255, 255, 255, 255))

function makeModel() {
	const root = new THREE.Group()
	const head = new THREE.Group()
	head.name = 'Head'
	const headMesh = new THREE.Mesh(
		new THREE.BoxGeometry(0.5, 0.5, 0.5),
		new THREE.MeshStandardMaterial(),
	)
	headMesh.name = 'Head_2'
	head.add(headMesh)
	root.add(head)
	return { root, head, headMesh }
}

describe('use-ears-mod-features', () => {
	test('applies and removes Ears mod feature meshes and emissive overlays', () => {
		const { root, head, headMesh } = makeModel()
		const ears: SkinEarsData = {
			skin: {
				base: { width: 1, height: 1, rgba: ONE_PIXEL_RGBA },
				emissive: { width: 1, height: 1, rgba: ONE_PIXEL_RGBA },
			},
			quads: [
				{
					part: 'head',
					texture: 'skin',
					positions: [
						[0, 0, 0],
						[1, 0, 0],
						[1, 1, 0],
						[0, 1, 0],
					],
					uvs: [
						[0, 0],
						[1, 0],
						[1, 1],
						[0, 1],
					],
				},
			],
		}

		applyEarsMod(root, ears)

		const featureGroup = head.children.find((child) => isEarsModFeature(child))
		expect(featureGroup).toBeDefined()
		expect(featureGroup?.children).toHaveLength(2)
		expect(headMesh.children).toHaveLength(1)
		expect((headMesh.material as THREE.MeshStandardMaterial).map).not.toBeNull()

		removeEarsMod(root)
		expect(head.children.find((child) => isEarsModFeature(child))).toBeUndefined()
		expect(headMesh.children).toHaveLength(0)
	})
})
