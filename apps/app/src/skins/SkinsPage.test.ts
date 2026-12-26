import { MinecraftSignInFailed } from '@amberite/contracts/accounts'
import type { Skin } from '@amberite/contracts/skins'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { ScrollFadesMount } from '@amberite/ui/components/modal/scroll-fades'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component, Subscription } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { FileDrop, RadioGroup } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import {
	MinecraftSignInErrorModal,
	SignInToMinecraft,
} from '../account/components/MinecraftAccounts.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { FitCapeList } from './EditSkinModal.ts'
import { EquipSkin, PickSkinTexture, RemoveSkin, SaveSkin, SkinsPageNoDeps } from './SkinsPage.ts'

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
			.shared(I18n, englishIntl)
			.loaded('reachable', undefined)
			.loaded('skins', skins)
			.loaded('capes', [])
			.keepPending('settings')
			.keepPending('texture')
			.loaded('accounts', [
				{ id: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Notch', active: true },
			])
			.expectMount(FocusInputOnClick({}))
			// The page scrolls with OverlayScrollbars.
			.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } })),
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
			.resolve(EquipSkin, { _tag: 'Done' }),
	),
)

it.effect('switching to an account that wears the same skin ends the preview', () =>
	Effect.map(scene, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Select Alex' }))
			.keepPending('texture')
			.expect(HtmlLocator.role('button', { name: 'Apply' }))
			.toExist()
			.loaded('accounts', [
				{ id: '853c80ef-3c37-49fd-aa49-938b674adae6', name: 'jeb_', active: true },
			])
			.subscription(
				Subscription.keyOf('worn', '853c80ef-3c37-49fd-aa49-938b674adae6:Steve:CLASSIC:'),
				{ _tag: 'ChangedWorn' },
			)
			.keepPending('texture')
			.expect(HtmlLocator.role('button', { name: 'Apply' }))
			.toBeAbsent(),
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
			.expectMount(FitCapeList({}))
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
			.resolve(SaveSkin, { _tag: 'Saved', skin: { ...wornMine, variant: 'SLIM' } }),
	),
)

it.effect('a PNG dropped among other files is added, and other files are ignored', () =>
	Effect.map(scene, (scene) => {
		const png = new File([], 'Me.PNG')
		return scene
			.childEmit(FileDrop, 'drop', { _tag: 'Picked', files: [new File([], 'notes.txt')] })
			.expectNone()
			.childEmit(FileDrop, 'drop', { _tag: 'Picked', files: [new File([], 'notes.txt'), png] })
			.expectExact(PickSkinTexture.make({ file: png }))
			.resolve(PickSkinTexture, { _tag: 'Done' })
	}),
)

it.effect('skins cannot be changed while offline', () =>
	Effect.map(scene, (scene) =>
		scene
			.connectivity(false)
			.expect(HtmlLocator.role('button', { name: 'Select Alex' }))
			.toBeDisabled()
			.expect(HtmlLocator.role('button', { name: 'Add skin' }))
			.toBeDisabled(),
	),
)

it.effect('a skin that could not be worn says why', () =>
	Effect.map(scene, (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Select Alex' }))
			.keepPending('texture')
			.click(HtmlLocator.role('button', { name: 'Apply' }))
			.expectExact(EquipSkin.make({ skin: alex }))
			.resolve(EquipSkin, { _tag: 'Failed', reason: 'other', detail: 'disk full' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'An error occurred', text: 'disk full', type: 'error' },
				}),
			),
	),
)

it.effect('a failed sign-in from the demo banner explains itself', () =>
	Effect.map(scene, (scene) =>
		scene
			.loaded('accounts', [])
			.click(HtmlLocator.role('button', { name: 'Sign in to Microsoft' }))
			.expectExact(SignInToMinecraft.make())
			.fail(SignInToMinecraft, new MinecraftSignInFailed({ reason: 'unknown', detail: 'no' }))
			.childEmit(MinecraftSignInErrorModal, 'sign-in-failed', { _tag: 'SignInAgain' })
			.expectExact(SignInToMinecraft.make())
			.resolve(SignInToMinecraft, Component.noop),
	),
)
