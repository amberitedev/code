import type { InstanceFileItem } from '@amberite/contracts/engine'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../i18n.ts'
import {
	BreadcrumbMarquee,
	ChangeFiles,
	CheckExtract,
	DownloadFile,
	FileList,
	ReadTextFile,
} from './FileList.ts'

const item = (path: string, type: InstanceFileItem['type']): InstanceFileItem => ({
	name: path.split('/').at(-1) ?? path,
	type,
	path,
	modified: 0,
	created: 0,
	size: type === 'file' ? 1 : null,
	count: type === 'directory' ? 1 : null,
	readOnly: false,
})

// Each text field focuses its input on a click anywhere in it: the search, and the name modal's.
const field = Locator.className('self-stretch')
const nameField = field.pipe(Locator.inside(Locator.tag('form')))
const searchField = Locator.and(field, Locator.not(nameField))

const breadcrumbs = Locator.className('breadcrumbs')
const rename = HtmlLocator.role('button', { name: 'Rename' })
const submitRename = rename.pipe(Locator.inside(Locator.tag('form')))
const renameItem = Locator.and(rename, Locator.not(submitRename))

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }

it.effect('renaming a file inside a folder keeps it in that folder', () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('config', 'directory')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.click(Locator.text('config'))
			.loaded('files', [item('config/options.txt', 'file')])
			.click(renameItem)
			.type(HtmlLocator.role('textbox'), 'renamed.txt')
			.click(submitRename)
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Move', source: 'config/options.txt', destination: 'config/renamed.txt' },
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: 'Move' }),
	),
)

it.effect('a text file opens in the editor and anything else downloads', () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('icon.png', 'file'), item('options.txt', 'file')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.click(Locator.text('icon.png'))
			.expectExact(DownloadFile.make({ ...at, path: 'icon.png', name: 'icon.png' }))
			.resolve(DownloadFile, { _tag: 'Ignored' })
			.click(Locator.text('options.txt'))
			.expectExact(
				ReadTextFile.make({ ...at, path: 'options.txt', name: 'options.txt', readOnly: false }),
			)
			.resolve(ReadTextFile, { _tag: 'Ignored' }),
	),
)

it.effect('a failed save keeps the edit unsaved', () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('options.txt', 'file')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.click(Locator.text('options.txt'))
			.resolve(ReadTextFile, {
				_tag: 'Read',
				path: 'options.txt',
				name: 'options.txt',
				text: 'fov:70',
				readOnly: false,
			})
			.type(HtmlLocator.role('textbox', { name: 'options.txt' }), 'fov:90')
			.click(HtmlLocator.role('button', { name: 'Save' }))
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Write', path: 'options.txt', text: 'fov:90' },
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Failed', title: 'failed', reason: 'disk full' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not change the files', text: 'disk full', type: 'error' },
				}),
			)
			.expect(Locator.text('You have unsaved changes.'))
			.toExist(),
	),
)

it.effect('extracting over existing files asks first, then overwrites them', () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('pack.zip', 'file')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.click(HtmlLocator.role('button', { name: 'Extract' }))
			.expectExact(CheckExtract.make({ ...at, item: item('pack.zip', 'file') }))
			.resolve(CheckExtract, {
				_tag: 'CheckedExtract',
				item: item('pack.zip', 'file'),
				conflicts: ['config/a.toml'],
			})
			.expect(Locator.text('config/a.toml'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Overwrite' }))
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Extract', path: 'pack.zip', name: 'pack.zip' },
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: 'Extract' }),
	),
)

it.effect('selected files zip together into one archive beside them', () => {
	const createZip = HtmlLocator.role('button', { name: 'Create ZIP' })
	return Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('a.txt', 'file'), item('b.txt', 'file')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.childEmit(Checkbox, 'select:a.txt', CheckboxEvents.Toggled({ checked: true }))
			.childEmit(Checkbox, 'select:b.txt', CheckboxEvents.Toggled({ checked: true }))
			.click(createZip.pipe(Locator.inside(HtmlLocator.role('toolbar'))))
			.click(createZip.pipe(Locator.inside(Locator.tag('form'))))
			.expectExact(
				ChangeFiles.make({
					...at,
					action: {
						_tag: 'Zip',
						request: {
							target_type: 'ManyPaths',
							parent: '',
							include: ['a.txt', 'b.txt'],
							target: 'archive.zip',
						},
					},
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: 'Zip' }),
	)
})

it.effect("clicking a row's checkbox doesn't open the file", () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('options.txt', 'file')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
			.click(HtmlLocator.role('checkbox', { name: 'Select options.txt' }))
			.expectIgnored(),
	),
)
