import type { InstanceFileItem } from '@amberite/contracts/engine'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { Menu, MenuEvents } from 'effect/ui/kit/Menu'
import { Router } from 'effect/ui'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../i18n.ts'
import {
	ChangeFiles,
	CheckExtract,
	DownloadFile,
	FileList,
	type FilesPlace,
	ReadTextFile,
} from './FileList.ts'
import { AppRoute } from '../routes.ts'
import { BreadcrumbMarquee } from './FileToolbar.ts'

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

const header = Locator.className('sticky')
const breadcrumbs = Locator.className('breadcrumbs')
const submitRename = HtmlLocator.role('button', { name: 'Rename' })
const pick = (value: string) => MenuEvents.Picked({ value })

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }

const open = (search: { readonly path?: string; readonly editing?: string }) =>
	Router.push(AppRoute, { _tag: 'InstanceFiles', params: { id: at.instanceId }, search })

const folder = (
	files: ReadonlyArray<InstanceFileItem>,
	place: FilesPlace,
	steps: (scene: HtmlScene.Steps<typeof FileList>) => void,
) =>
	Effect.map(HtmlScene.make(FileList, { ...at, ...place }), (scene) => {
		const shown = scene
			.shared(I18n, englishIntl)
			.loaded('files', files)
			.loaded('root', 'Survival')
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.expectMount(breadcrumbs, BreadcrumbMarquee({}))
		steps(
			place.editing === undefined
				? shown.expectMount(header, StickyObserverMount({ label: 'FileList' }))
				: shown,
		)
	})

const saveFile = HtmlLocator.role('button', { name: 'Save' }).pipe(
	Locator.inside(Locator.className('floating-action-bar')),
)
const attempt = { _tag: 'Navigate' as const, href: '/', replace: false }
const save = ChangeFiles.make({
	...at,
	action: { _tag: 'Write', path: 'options.txt', text: 'fov:90' },
})

it.effect('renaming a file inside a folder keeps it in that folder', () =>
	folder([item('config/options.txt', 'file')], { path: 'config' }, (scene) =>
		scene
			.childEmit(Menu, 'config/options.txt', pick('rename'))
			.type(HtmlLocator.role('textbox').pipe(Locator.inside(Locator.tag('form'))), 'renamed.txt')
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
	folder([item('icon.png', 'file'), item('options.txt', 'file')], {}, (scene) =>
		scene
			.click(Locator.text('icon.png'))
			.expectExact(DownloadFile.make({ ...at, path: 'icon.png', name: 'icon.png' }))
			.resolve(DownloadFile, { _tag: 'Ignored' })
			.click(Locator.text('options.txt'))
			.expectExact(open({ editing: 'options.txt' }))
			.resolve(Router.Push, 'navigated'),
	),
)

it.effect('a failed save keeps the edit, and leaving with it asks first', () =>
	folder([item('options.txt', 'file')], { editing: 'options.txt' }, (scene) =>
		scene
			.expectExact(ReadTextFile.make({ ...at, path: 'options.txt' }))
			.resolve(ReadTextFile, { _tag: 'Read', path: 'options.txt', text: 'fov:70' })
			.type(HtmlLocator.role('textbox', { name: 'options.txt' }), 'fov:90')
			.click(saveFile)
			.expectExact(save)
			.resolve(ChangeFiles, { _tag: 'Failed', title: 'failed', reason: 'disk full' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not change the files', text: 'disk full', type: 'error' },
				}),
			)
			.expect(Locator.text('You have unsaved changes.'))
			.toExist()
			.subscription('effect/ui/Router/blocked:"files"', { _tag: 'TriedToLeave', attempt })
			.click(HtmlLocator.role('button', { name: 'Discard' }))
			.expectExact(Router.Retry.make({ attempt }))
			.resolve(Router.Retry, 'navigated')
			.expect(Locator.text('You have unsaved changes.'))
			.toBeAbsent(),
	),
)

it.effect("the browser's own Back keeps an unsaved file open and asks", () => {
	const place = { path: 'config', editing: 'config/a.txt' }
	return folder([], place, (scene) =>
		scene
			.resolve(ReadTextFile, { _tag: 'Read', path: 'config/a.txt', text: 'a' })
			.type(HtmlLocator.role('textbox', { name: 'a.txt' }), 'b')
			.subscription('effect/ui/Router', {
				_tag: 'Arrived',
				path: 'config',
				editing: null,
				index: 3,
			})
			.expectExact(
				Router.patchSearch(
					AppRoute,
					{ _tag: 'InstanceFiles', params: { id: at.instanceId }, search: place },
					place,
					{ history: 'push' },
				),
			)
			.resolve(Router.PatchSearch, 'navigated')
			.expect(HtmlLocator.role('textbox', { name: 'a.txt' }))
			.toHaveValue('b')
			.click(HtmlLocator.role('button', { name: 'Discard' }))
			.expectExact(Router.Retry.make({ attempt: { _tag: 'Go', index: 3 } }))
			.resolve(Router.Retry, 'navigated'),
	)
})

it.effect('extracting over existing files asks first, then overwrites them', () =>
	folder([item('pack.zip', 'file')], {}, (scene) =>
		scene
			.childEmit(Menu, 'pack.zip', pick('extract'))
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
	return folder([item('a.txt', 'file'), item('b.txt', 'file')], {}, (scene) =>
		scene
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
	folder([item('options.txt', 'file')], {}, (scene) =>
		scene.click(HtmlLocator.role('checkbox', { name: 'Select options.txt' })).expectIgnored(),
	),
)

it.effect('a managed mods folder takes no new files', () =>
	folder([item('mods/sodium.jar', 'file')], { path: 'mods' }, (scene) =>
		scene.expect(HtmlLocator.role('button', { name: 'Upload files' })).toBeDisabled(),
	),
)
