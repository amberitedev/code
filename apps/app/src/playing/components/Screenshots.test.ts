import { FitActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import {
	ImageViewerEditor,
	ImageViewerEditorEvents,
} from '@amberite/ui/components/image-viewer-editor/ImageViewerEditor'
import { GroupedRows, GroupedRowsEvents } from '@amberite/ui/components/base/GroupedRows'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { ScreenshotActionFailed } from '@amberite/contracts/desktop'
import { Command, Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { SaveScreenshotsView } from '../keptScreenshotsView.ts'
import { defaultScreenshotsView, type ScreenshotsView } from '../screenshots.ts'
import {
	ChangeScreenshots,
	CreateScreenshotGroup,
	ExportScreenshots,
	RetryScreenshots,
	RevealCard,
	SaveEditedScreenshot,
	ScreenshotsNoDeps,
	Wait,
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

/** `expectExact` compares only a command's arguments, but takes one whose failure is handled. */
const settled = Command.match({
	onSuccess: () => Component.noop,
	onFailure: () => Component.noop,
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

/** A group's header, its name being typed over. */
const renaming = (name: string) =>
	Locator.make(`the header renaming ${name}`, (root) => {
		const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
			node,
			...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
		]
		return nodes(root).filter(
			(node) => node.props?.['renaming'] === true && node.props['name'] === name,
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

/** The round button on a card, not the card, which has the same name while others are selected. */
const select = (fileName: string) =>
	Locator.and(HtmlLocator.role('button', { name: `Select ${fileName}` }), Locator.tag('button'))

const scene = (
	view: Partial<ScreenshotsView>,
	steps: (scene: HtmlScene.Steps<typeof ScreenshotsNoDeps>) => void,
) =>
	Effect.map(HtmlScene.make(ScreenshotsNoDeps, { instanceId: 'Survival' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('screenshots', [shot('a.png'), shot('b.png', 'trip')])
				.loaded('groups', [{ id: 'trip', name: 'Trip' }])
				.loaded('instances', [])
				.loaded('view', { ...defaultScreenshotsView, ...view })
				.expectMount(FocusInputOnClick({}))
				.expectMount(
					HtmlLocator.role('button', { name: 'Sort: Date taken, Newest first' }),
					AnimateWidth({}),
				)
				.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({})),
		),
	)

it.effect('opens a screenshot once the only selected one is gone from disk', () =>
	scene({}, (s) =>
		s
			.click(select('a.png'))
			.expectMount(FitActionBar({}))
			.loaded('screenshots', [shot('b.png')])
			.click(HtmlLocator.role('button', { name: 'b.png' }))
			.expect(viewer('b.png'))
			.toExist(),
	),
)

it.effect('exports the selected screenshots', () =>
	scene({}, (s) =>
		s
			.expect(Locator.text('2 selected'))
			.toBeAbsent()
			.click(select('a.png'))
			.expectMount(FitActionBar({}))
			.click(select('b.png'))
			.expect(Locator.text('2 selected'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Export ZIP' }))
			.expectExact(ExportScreenshots)
			.resolve(ExportScreenshots, true),
	),
)

it.effect('takes the selection out of its group, and confirms before deleting it', () =>
	scene({}, (s) =>
		s
			.click(select('b.png'))
			.expectMount(FitActionBar({}))
			.click(HtmlLocator.role('button', { name: 'Ungroup' }))
			.expectExact(
				ChangeScreenshots.make({
					change: { _tag: 'SetGroup', screenshotIds: ['b.png'], groupId: null },
				}).pipe(settled),
			)
			.resolve(ChangeScreenshots, Component.noop)
			.expect(Locator.text('1 selected'))
			.toBeAbsent()
			.click(select('a.png'))
			.expectMount(FitActionBar({}))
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

it.effect('a new group takes selected screenshots the search hides too', () =>
	scene({}, (s) =>
		s
			.click(select('a.png'))
			.expectMount(FitActionBar({}))
			.click(select('b.png'))
			.type(HtmlLocator.role('textbox'), 'b.png')
			.expect(Locator.text('2 selected'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Group' }))
			.expectExact(
				CreateScreenshotGroup.make({ name: 'Group 2', screenshotIds: ['a.png', 'b.png'] }).pipe(
					settled,
				),
			)
			.resolve(CreateScreenshotGroup, 'new')
			.expectExact(SaveScreenshotsView)
			.resolve(SaveScreenshotsView, Component.noop),
	),
)

it.effect('a new group takes the selection, and shows with its name ready to type over', () =>
	scene({}, (s) =>
		s
			.click(select('a.png'))
			.expectMount(FitActionBar({}))
			.click(HtmlLocator.role('button', { name: 'Group' }))
			.expectExact(
				CreateScreenshotGroup.make({ name: 'Group 2', screenshotIds: ['a.png'] }).pipe(settled),
			)
			.resolve(CreateScreenshotGroup, 'new')
			.expectExact(
				SaveScreenshotsView.make({
					page: 'instance',
					view: { ...defaultScreenshotsView, groupBy: 'custom' },
				}),
			)
			.resolve(SaveScreenshotsView, Component.noop)
			.expect(Locator.text('1 selected'))
			.toBeAbsent()
			.loaded('groups', [
				{ id: 'new', name: 'Group 2' },
				{ id: 'trip', name: 'Trip' },
			])
			.expect(renaming('Group 2'))
			.toExist(),
	),
)

it.effect('screenshots dropped on a group join it', () =>
	scene({ groupBy: 'custom' }, (s) =>
		s
			.childEmit(
				GroupedRows,
				'sections',
				GroupedRowsEvents.Moved({ ids: ['a.png'], group: 'group:trip', copy: false }),
			)
			.expectExact(
				ChangeScreenshots.make({
					change: { _tag: 'SetGroup', screenshotIds: ['a.png'], groupId: 'trip' },
				}).pipe(settled),
			)
			.resolve(ChangeScreenshots, Component.noop),
	),
)

it.effect('shows why the screenshots failed to load, and asks for them again', () =>
	Effect.map(HtmlScene.make(ScreenshotsNoDeps, { instanceId: 'Survival' }), (s) =>
		s
			.shared(I18n, englishIntl)
			.loadFailed('screenshots', new ScreenshotActionFailed({ reason: 'The App is gone.' }))
			.loaded('groups', [])
			.loaded('instances', [])
			.loaded('view', defaultScreenshotsView)
			.expect(Locator.text('Failed to load screenshots'))
			.toExist()
			.expect(Locator.text('The App is gone.'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Retry' }))
			.resolve(RetryScreenshots, Component.noop),
	),
)

it.effect(
	'cancelling an edit started on a card closes the viewer, one started in it does not',
	() =>
		scene({}, (s) =>
			s
				.click(
					Locator.inside(
						HtmlLocator.role('button', { name: 'a.png' }),
						HtmlLocator.role('button', { name: 'Edit screenshot' }),
					),
				)
				.expect(viewer('a.png', true))
				.toExist()
				.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.FinishedEditing())
				.expect(viewer(null))
				.toExist()
				.click(HtmlLocator.role('button', { name: 'a.png' }))
				.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.RequestedEdit())
				.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.FinishedEditing())
				.expect(viewer('a.png'))
				.toExist(),
		),
)

it.effect('opens a screenshot in the viewer, then shows and outlines the edited copy saved', () =>
	scene({}, (s) =>
		s
			.expect(viewer(null))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'a.png' }))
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
			.expectExact(
				Wait.make({ id: 'a (edited).png', millis: 2400 }).pipe(Command.map(() => Component.noop)),
			)
			.expect(viewer('a.png'))
			.toExist()
			.loaded('screenshots', [shot('a.png'), shot('a (edited).png'), shot('b.png', 'trip')])
			.expectMount(RevealCard({}))
			.expect(viewer('a (edited).png'))
			.toExist()
			.resolve(Wait, 'a (edited).png')
			.childEmit(ImageViewerEditor, 'viewer', ImageViewerEditorEvents.Hide())
			.expect(viewer(null))
			.toExist(),
	),
)
