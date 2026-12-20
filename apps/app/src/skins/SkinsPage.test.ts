import type { Skin } from '@amberite/contracts/skins'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { ScrollFadesMount } from '@amberite/ui/components/modal/scroll-fades'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { RadioGroup } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { defaultSkins, EquipSkin, RemoveSkin, SaveSkin, SkinsPageNoDeps } from './SkinsPage.ts'

const skin = (textureKey: string, overrides: Partial<Skin> = {}): Skin => ({
	textureKey,
	name: textureKey,
	section: null,
	variant: 'CLASSIC',
	capeId: null,
	texture: `https://textures.minecraft.net/texture/${textureKey}`,
	source: 'default',
	isEquipped: false,
	...overrides,
})

const steve = skin('Steve', { isEquipped: true })
const alex = skin('Alex', { variant: 'SLIM' })
const mine = skin('Mine', { source: 'custom' })
const wornMine = { ...mine, isEquipped: true }

const sceneWith = (skins: ReadonlyArray<Skin>) =>
	Effect.map(HtmlScene.make(SkinsPageNoDeps, {}), (scene) =>
		scene
			.loaded('skins', skins)
			.loaded('capes', [])
			.keepPending('settings')
			.keepPending('texture')
			.loaded('accounts', [
				{ id: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Notch', active: true },
			])
			// The page scrolls with OverlayScrollbars.
			.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.expectMount(
				OverlayScrollbarsMount({ fade: true, options: { overflow: { x: 'hidden', y: 'scroll' } } }),
			),
	)
const scene = sceneWith([steve, alex, mine])

it.effect('a click previews the skin and Apply wears it', () =>
	Effect.map(scene, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Select Alex' }))
			.keepPending('texture')
			.expectNone()
			.click(HtmlLocator.role('button', { name: 'Apply' }))
			.expectExact(EquipSkin.make({ skin: alex }))
			.resolve(EquipSkin, { _tag: 'Done' })
			.keepPending('texture'),
	),
)

/** Whether the remove confirm is open, as the page draws it. */
const removeConfirmOpen = (node: unknown): boolean | undefined => {
	if (typeof node !== 'object' || node === null) return undefined
	if ('_tag' in node && node._tag === 'Child' && 'key' in node && node.key === 'remove')
		return 'props' in node &&
			typeof node.props === 'object' &&
			node.props !== null &&
			'open' in node.props
			? node.props.open === true
			: undefined
	const children = 'children' in node && Array.isArray(node.children) ? node.children : []
	for (const child of children) {
		const open = removeConfirmOpen(child)
		if (open !== undefined) return open
	}
	return undefined
}

it.effect('removing a saved skin asks first, and Proceed removes it', () =>
	Effect.map(scene, (scene) =>
		scene
			.check((current) => expect(removeConfirmOpen(current.view())).toBe(false))
			.click(HtmlLocator.role('button', { name: 'Delete skin' }))
			.check((current) => expect(removeConfirmOpen(current.view())).toBe(true))
			.expectNone()
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(RemoveSkin.make({ skin: mine }))
			.resolve(RemoveSkin, { _tag: 'Done' }),
	),
)

it.effect('editing a saved skin saves its new arms only once they change', () =>
	Effect.map(sceneWith([{ ...steve, isEquipped: false }, alex, wornMine]), (scene) =>
		scene
			// The preview's own Edit skin, for the skin worn now.
			.click(
				Locator.and(
					HtmlLocator.role('button', { name: 'Edit skin' }),
					Locator.not(Locator.attr('aria-label')),
				),
			)
			.keepPending('editTexture')
			.expectMount(ScrollFadesMount({}))
			// Nothing changed yet, so Save is off.
			.expect(HtmlLocator.role('button', { name: 'Save skin' }))
			.toBeDisabled()
			.childEmit(RadioGroup, 'arm-style', { _tag: 'Picked', value: 'SLIM' })
			.click(HtmlLocator.role('button', { name: 'Save skin' }))
			.expectExact(
				SaveSkin.make({
					editor: { skin: wornMine, upload: null, variant: 'SLIM', capeId: null, saving: false },
					cape: null,
				}),
			)
			.resolve(SaveSkin, { _tag: 'Saved' }),
	),
)

it('shows each default skin with its own arms once, Steve and Alex first', () => {
	const kai = skin('Kai')
	const shown = defaultSkins([
		kai,
		skin('Kai', { variant: 'SLIM' }),
		alex,
		skin('Alex'),
		skin('Steve', { variant: 'SLIM' }),
		steve,
		mine,
	])
	expect(shown).toEqual([steve, alex, kai])
})
