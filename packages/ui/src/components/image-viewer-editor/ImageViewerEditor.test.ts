import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { ImageViewerEditor, ImageViewerEditorEvents } from './ImageViewerEditor.ts'
import { EditStage, initialStageState } from './stage.ts'

const item = (id: string) => ({ id, src: `asset://${id}`, alt: id, path: `C:/shots/${id}` })
const items = [item('a.png'), item('b.png'), item('c.png')]
const loaded = { ...initialStageState, loaded: true }
const stage = (editing: boolean) =>
	EditStage({ src: 'asset://b.png', path: 'C:/shots/b.png', alt: 'b.png', editing, requests: [] })

const scene = (editing: boolean) =>
	HtmlScene.make(ImageViewerEditor, { items, activeId: 'b.png', editing, saving: false })

it.effect('shows where the image is in the list and pages through it', () =>
	Effect.map(scene(false), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.expectMount(stage(false))
			.expect(Locator.text('/ 3'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Next image' }))
			.emitted(ImageViewerEditorEvents.Show({ id: 'c.png' }))
			.click(HtmlLocator.role('button', { name: 'Previous image' }))
			.emitted(ImageViewerEditorEvents.Show({ id: 'a.png' }))
			.click(HtmlLocator.role('button', { name: 'Edit' }))
			.emitted(ImageViewerEditorEvents.RequestedEdit()),
	),
)

it.effect('saves the drawn image once the canvas has exported it', () =>
	Effect.map(scene(true), (scene) =>
		scene
			.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
			.expectMount(stage(true))
			.expect(HtmlLocator.role('toolbar', { name: 'Image editing tools' }))
			.toExist()
			.mounted(EditStage, { _tag: 'Changed', state: loaded })
			.click(HtmlLocator.role('button', { name: 'Save copy' }))
			.mounted(EditStage, { _tag: 'Exported', mode: 'create_copy', png: new Uint8Array([1]) })
			.emitted(
				ImageViewerEditorEvents.Save({
					id: 'b.png',
					png: new Uint8Array([1]),
					mode: 'create_copy',
				}),
			),
	),
)
