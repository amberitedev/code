import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import {
	ImageViewerEditor,
	ImageViewerEditorEvents,
} from '@amberite/effect-ui/components/image-viewer-editor/ImageViewerEditor'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { instance } from '../testInstance.ts'
import {
	ChangeScreenshots,
	ExportScreenshots,
	SaveEditedScreenshot,
	ScreenshotsNoDeps,
} from './Screenshots.ts'

const shot = (fileName: string, groupId: string | null = null) => ({
	id: fileName,
	instanceId: 'Survival',
	instanceName: 'Survival',
	fileName,
	createdAt: DateTime.makeUnsafe('2026-12-01T12:00:00Z'),
	modifiedAt: 0,
	groupId,
	path: `C:/Survival/screenshots/${fileName}`,
	url: '',
})

/** An open child modal. A Scene draws a child component as a node of its props. */
const openModal = (title: string) =>
	Locator.make(`the open ${title} modal`, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter(
			(node) =>
				node.tag === undefined && node.props?.['open'] === true && node.props['title'] === title,
		)
	})

/** The viewer, showing `id`, or closed when `id` is null. */
const viewer = (id: string | null, editing = false) =>
	Locator.make(`the viewer on ${id}`, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter(
			(node) =>
				node.tag === undefined &&
				node.props !== undefined &&
				'activeId' in node.props &&
				node.props['activeId'] === id &&
				node.props['editing'] === editing,
		)
	})

const select = (fileName: string) => HtmlLocator.role('checkbox', { name: `Select ${fileName}` })

const scene = (steps: (scene: HtmlScene.Steps<typeof ScreenshotsNoDeps>) => void) =>
	Effect.map(HtmlScene.make(ScreenshotsNoDeps, { instanceId: 'Survival' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('screenshots', [shot('a.png'), shot('b.png', 'trip')])
				.loaded('groups', [{ id: 'trip', name: 'Trip' }])
				.loaded('instances', [instance('Survival'), instance('Creative')])
				.expectMount(FocusInputOnClick({})),
		),
	)

it.effect('exports the selected screenshots and clears the selection after', () =>
	scene((s) =>
		s
			.expect(Locator.text('2 selected'))
			.toBeAbsent()
			.click(select('a.png'))
			.click(select('b.png'))
			.expect(Locator.text('2 selected'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Export ZIP' }))
			.expectExact(ExportScreenshots)
			.resolve(ExportScreenshots, true)
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Screenshots exported', type: 'success' },
				}),
			)
			.expect(Locator.text('2 selected'))
			.toBeAbsent(),
	),
)

it.effect('takes the selection out of its group, and confirms before deleting it', () =>
	scene((s) =>
		s
			.click(select('b.png'))
			.click(HtmlLocator.role('button', { name: 'Remove from group' }))
			.expectExact(ChangeScreenshots)
			.resolve(ChangeScreenshots, Component.noop)
			.click(select('a.png'))
			.expect(openModal('Delete selected screenshots'))
			.toBeAbsent()
			.click(
				Locator.inside(
					HtmlLocator.role('toolbar', { name: 'Selected screenshots' }),
					HtmlLocator.role('button', { name: 'Delete' }),
				),
			)
			.expect(openModal('Delete screenshot'))
			.toExist(),
	),
)

it.effect('opens a screenshot in the viewer and saves an edited copy of it', () =>
	scene((s) =>
		s
			.expect(viewer(null))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Open a.png' }))
			.expect(viewer('a.png'))
			.toExist()
			.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.RequestedEdit())
			.expect(viewer('a.png', true))
			.toExist()
			.childEmit(
				ImageViewerEditor,
				'viewer',
				ImageViewerEditorEvents.Save({
					id: 'a.png',
					png: new Uint8Array([1]),
					mode: 'create_copy',
				}),
			)
			.expectExact(SaveEditedScreenshot)
			.resolve(SaveEditedScreenshot, 'a (edited).png')
			.expect(viewer('a.png'))
			.toExist()
			.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.Hide())
			.expect(viewer(null))
			.toExist(),
	),
)
