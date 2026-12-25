import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { FileBusy, FileNotFound, type InstanceFileItem } from '@amberite/contracts/engine'
import { FitActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { FileDrop } from 'effect/ui/kit/FileDrop'
import { Menu, MenuEvents } from 'effect/ui/kit/Menu'
import { type Command, Router } from 'effect/ui'
import { Locator } from 'effect/ui/testing'
import { expect, it } from '@effect/vitest'
import { AceEditorEvent, AceEditorMount } from '@amberite/ui/composables/ace-editor'

import { englishIntl } from '../i18n.ts'
import {
	ChangeFiles,
	CheckExtract,
	CheckUpload,
	DeleteFiles,
	FileList,
	type FilesPlace,
	ReadTextFile,
} from './FileList.ts'
import { AppRoute } from '../routes.ts'
import { FillPage, type FileSearch, type FileSearchAction, searchFile } from './FileEditor.ts'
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
const nameForm = Locator.tag('form')
/** The code editor's own text changed. */
const typed = (value: string) => AceEditorEvent.Changed({ value })
const pick = (value: string) => MenuEvents.Picked({ value })

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }

const open = (search: { readonly path?: string; readonly editing?: string }) =>
	Router.push(AppRoute, { _tag: 'InstanceFiles', params: { id: at.instanceId }, search })

/** A server's files on a Core, where a folder can be zipped. */
const onCore = {
	where: { _tag: 'Core' as const, coreId: 'home', name: 'Home' },
	instanceId: 'survival',
}

const folder = (
	files: ReadonlyArray<InstanceFileItem>,
	{ on = at, ...place }: FilesPlace & { readonly on?: typeof at | typeof onCore },
	steps: (scene: HtmlScene.Steps<typeof FileList>) => void,
) =>
	Effect.map(HtmlScene.make(FileList, { ...on, ...place }), (scene) => {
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
				: shown.expectMount(Locator.className('h-[300px]'), FillPage({})),
		)
	})

const saveFile = HtmlLocator.role('button', { name: 'Save' }).pipe(
	Locator.inside(Locator.className('floating-action-bar')),
)
const extractionStarted = NotificationChange.Added({
	notification: { title: 'Extraction started', type: 'success' },
})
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
			.submit(nameForm)
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Move', source: 'config/options.txt', destination: 'config/renamed.txt' },
				}),
			)
			.resolve(ChangeFiles, {
				_tag: 'Moved',
				source: 'config/options.txt',
				destination: 'config/renamed.txt',
			})
			.subscription('effect/ui/html/document:"keydown"', { _tag: 'PressedUndo' })
			.expectExact(
				ChangeFiles.make({
					...at,
					action: {
						_tag: 'Move',
						source: 'config/renamed.txt',
						destination: 'config/options.txt',
						by: 'undo',
					},
				}),
			)
			.resolve(ChangeFiles, {
				_tag: 'Moved',
				source: 'config/renamed.txt',
				destination: 'config/options.txt',
				by: 'undo',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Rename undone',
						text: 'options.txt has been restored to its original name',
						type: 'success',
					},
				}),
			),
	),
)

it.effect('an undo that failed does not block the one before it', () =>
	folder([item('a.txt', 'file')], {}, (scene) => {
		const move = (source: string, destination: string) => ({
			_tag: 'Moved' as const,
			source,
			destination,
		})
		const undo = (source: string, destination: string) =>
			ChangeFiles.make({ ...at, action: { _tag: 'Move', source, destination, by: 'undo' } })
		const rename = (name: string) =>
			scene
				.childEmit(Menu, 'a.txt', pick('rename'))
				.type(HtmlLocator.role('textbox').pipe(Locator.inside(Locator.tag('form'))), name)
				.submit(nameForm)
				.resolve(ChangeFiles, move('a.txt', name))
		rename('b.txt')
		rename('c.txt')
		scene
			.subscription('effect/ui/html/document:"keydown"', { _tag: 'PressedUndo' })
			.expectExact(undo('c.txt', 'a.txt'))
			.resolve(ChangeFiles, { _tag: 'RevertFailed', by: 'undo', kind: 'rename' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Undo failed',
						text: 'Failed to undo the last rename operation',
						type: 'error',
					},
				}),
			)
			.subscription('effect/ui/html/document:"keydown"', { _tag: 'PressedUndo' })
			.expectExact(undo('b.txt', 'a.txt'))
			.resolve(ChangeFiles, { ...move('b.txt', 'a.txt'), by: 'undo' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Rename undone',
						text: 'a.txt has been restored to its original name',
						type: 'success',
					},
				}),
			)
	}),
)

it.effect('a name that cannot be used says why, and nothing changes', () =>
	folder([item('config', 'directory')], {}, (scene) =>
		scene
			.childEmit(Menu, 'config', pick('rename'))
			.type(HtmlLocator.role('textbox').pipe(Locator.inside(nameForm)), 'my/config')
			.submit(nameForm)
			.expectNone()
			.expect(Locator.text('Name must contain only alphanumeric', { exact: false }))
			.toExist(),
	),
)

it.effect('a text file opens in the editor and an archive does not', () =>
	folder([item('pack.zip', 'file'), item('options.txt', 'file')], {}, (scene) =>
		scene
			.click(Locator.text('pack.zip'))
			.expectNone()
			.click(Locator.text('options.txt'))
			.expectExact(open({ editing: 'options.txt' }))
			.resolve(Router.Push, 'navigated'),
	),
)

it.effect('a failed save keeps the edit, and leaving with it asks first', () =>
	folder([item('options.txt', 'file')], { editing: 'options.txt' }, (scene) =>
		scene
			.expectExact(ReadTextFile.make({ ...at, path: 'options.txt' }))
			.resolve(ReadTextFile, { _tag: 'Read', path: 'options.txt', text: 'fov:70', lossy: false })
			.mounted(AceEditorMount, typed('fov:90'))
			.click(saveFile)
			.expectExact(save)
			.resolve(ChangeFiles, { _tag: 'Failed', failure: 'Write', reason: 'disk full' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Save failed', text: 'Could not save the file.', type: 'error' },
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
			.resolve(ReadTextFile, { _tag: 'Read', path: 'config/a.txt', text: 'a', lossy: false })
			.mounted(AceEditorMount, typed('b'))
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
			.expect(Locator.text('You have unsaved changes.'))
			.toExist()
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
			.expect(Locator.text('config/a.toml', { exact: false }))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Overwrite' }))
			.sent(Notifications, extractionStarted)
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Extract', path: 'pack.zip' },
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: { _tag: 'Extract', path: 'pack.zip' } }),
	),
)

it.effect('uploading over existing files asks first, then replaces them', () => {
	const uploads = [new File(['new'], 'options.txt')]
	return folder([item('options.txt', 'file')], {}, (scene) =>
		scene
			.childEmit(FileDrop, 'drop', { _tag: 'Picked', files: uploads })
			.expectExact(CheckUpload.make({ ...at, folder: '', uploads }))
			.resolve(CheckUpload, {
				_tag: 'CheckedUpload',
				folder: '',
				uploads,
				conflicts: ['options.txt'],
			})
			.expect(Locator.text('Will overwrite options.txt'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Overwrite' }))
			.expectExact(
				ChangeFiles.make({ ...at, action: { _tag: 'Upload', folder: '', files: uploads } }),
			)
			.resolve(ChangeFiles, {
				_tag: 'Done',
				action: { _tag: 'Upload', folder: '', files: uploads },
			}),
	)
})

it.effect('a file that is not UTF-8 can be read but not changed', () =>
	folder([item('options.txt', 'file')], { editing: 'options.txt' }, (scene) =>
		scene
			.resolve(ReadTextFile, { _tag: 'Read', path: 'options.txt', text: 'fov\uFFFD', lossy: true })
			.expectMount(Locator.className('h-[300px]'), FillPage({}))
			.expectMount(
				AceEditorMount({
					value: 'fov\uFFFD',
					lang: 'text',
					readOnly: true,
					query: null,
					step: null,
				}),
			),
	),
)

/** Runs a command's handler over an engine with these `files`. */
const onDisk =
	(files: Partial<Engine['Service']>) =>
	<A, E, R>(test: Effect.Effect<A, E, R>) =>
		test.pipe(
			Effect.provide(
				Layer.mergeAll(DeleteFiles.layer, CheckUpload.layer, ReadTextFile.layer).pipe(
					Layer.provide(Layer.mergeAll(Layer.mock(Engine)(files), Layer.mock(Cores)({}))),
				),
			),
			// The handlers use none of the services a running App adds.
			Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
		)

it.effect(
	'a file that fails leaves the rest of a bulk delete to go, and one already gone counts',
	() => {
		const deleted: Array<string> = []
		return Effect.gen(function* () {
			const remove = yield* DeleteFiles
			const items = ['gone.txt', 'held.txt', 'a.txt'].map((path) => item(path, 'file'))
			expect(yield* remove({ ...at, items })).toMatchObject({
				_tag: 'FailedDelete',
				left: ['held.txt'],
			})
			expect(deleted).toEqual(['a.txt'])
		}).pipe(
			onDisk({
				DeleteInstanceFile: (({ path }: { readonly path: string }) =>
					path === 'gone.txt'
						? Effect.fail(new FileNotFound({ path }))
						: path === 'held.txt'
							? Effect.fail(new FileBusy({ path, cause: 'held' }))
							: Effect.sync(
									() => void deleted.push(path),
								)) as Engine['Service']['DeleteInstanceFile'],
			}),
		)
	},
)

it.effect('an upload knows a name that differs only in case', () => {
	const uploads = [new File([''], 'Options.txt'), new File([''], 'new.txt')]
	return Effect.gen(function* () {
		const check = yield* CheckUpload
		expect(yield* check({ ...at, folder: 'config', uploads })).toMatchObject({
			conflicts: ['config/options.txt'],
		})
	}).pipe(
		onDisk({
			ListInstanceFiles: (() =>
				Effect.succeed([
					item('config/options.txt', 'file'),
					item('config/other.txt', 'file'),
				])) as Engine['Service']['ListInstanceFiles'],
		}),
	)
})

it.effect('a file with other than UTF-8 text is read as one that saving would damage', () =>
	Effect.gen(function* () {
		const read = yield* ReadTextFile
		expect(yield* read({ ...at, path: 'latin.txt' })).toMatchObject({ lossy: true })
		expect(yield* read({ ...at, path: 'utf8.txt' })).toMatchObject({ text: 'café', lossy: false })
	}).pipe(
		onDisk({
			ReadInstanceFile: (({ path }: { readonly path: string }) =>
				Stream.make(
					path === 'utf8.txt'
						? new TextEncoder().encode('café')
						: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
				)) as Engine['Service']['ReadInstanceFile'],
		}),
	),
)

it.effect("an instance's selected files can't be zipped, as only a server's can", () =>
	folder([item('a.txt', 'file')], {}, (scene) =>
		scene
			.childEmit(Checkbox, 'select:a.txt', CheckboxEvents.Toggled({ checked: true }))
			.expectMount(FitActionBar({}))
			.expect(HtmlLocator.role('button', { name: 'Create ZIP' }))
			.toBeAbsent(),
	),
)

it.effect('a zip leaves out selected files a search hides', () =>
	folder([item('a.txt', 'file'), item('b.txt', 'file')], { on: onCore }, (scene) =>
		scene
			.childEmit(Checkbox, 'select:a.txt', CheckboxEvents.Toggled({ checked: true }))
			.expectMount(FitActionBar({}))
			.childEmit(Checkbox, 'select:b.txt', CheckboxEvents.Toggled({ checked: true }))
			.type(HtmlLocator.role('textbox', { name: 'Search files' }), 'b.txt')
			.click(
				HtmlLocator.role('button', { name: 'Create ZIP' }).pipe(
					Locator.inside(HtmlLocator.role('toolbar')),
				),
			)
			.submit(nameForm)
			.expectExact(
				ChangeFiles.make({
					...onCore,
					action: {
						_tag: 'Zip',
						request: {
							target_type: 'ManyPaths',
							parent: '',
							include: ['b.txt'],
							target: 'archive.zip',
						},
					},
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: { _tag: 'Refresh' } }),
	),
)

it.effect('selected files zip together into one archive beside them', () => {
	const action = {
		_tag: 'Zip' as const,
		request: {
			target_type: 'ManyPaths' as const,
			parent: '',
			include: ['a.txt', 'b.txt'],
			target: 'archive.zip',
		},
	}
	const createZip = HtmlLocator.role('button', { name: 'Create ZIP' })
	return folder([item('a.txt', 'file'), item('b.txt', 'file')], { on: onCore }, (scene) =>
		scene
			.childEmit(Checkbox, 'select:a.txt', CheckboxEvents.Toggled({ checked: true }))
			.expectMount(FitActionBar({}))
			.childEmit(Checkbox, 'select:b.txt', CheckboxEvents.Toggled({ checked: true }))
			.click(createZip.pipe(Locator.inside(HtmlLocator.role('toolbar'))))
			.submit(nameForm)
			.expectExact(ChangeFiles.make({ ...onCore, action }))
			.resolve(ChangeFiles, { _tag: 'Done', action })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'ZIP created', text: 'Created /archive.zip', type: 'success' },
				}),
			),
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

it('a search in a file wraps around its matches, and replacing keeps the replacement', () => {
	const text = 'fov fov FOV'
	const step = (kind: 'next' | 'previous' | 'replace') => ({ _tag: 'Step' as const, kind })
	const after = (...actions: ReadonlyArray<FileSearchAction>) =>
		actions.reduce((search: FileSearch | null, action) => searchFile(search, action, text), null)
	const found = [{ _tag: 'Toggle' as const }, { _tag: 'Type' as const, query: 'fov' }]
	expect(after(...found, step('previous'))?.current).toBe(3)
	expect(after(...found, step('previous'), step('next'))?.current).toBe(1)
	expect(
		after(...found, { _tag: 'TypeReplacement', text: 'x' }, step('replace'))?.step,
	).toMatchObject({ kind: 'replace', text: 'x' })
	expect(after(...found, { _tag: 'Toggle' })).toBe(null)
})
