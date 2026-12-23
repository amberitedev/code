import { InstanceFileItem, InstanceZipRequest } from '@amberite/contracts/engine'
import { type EngineClient, Where } from '@amberite/client-runtime/instances'
import {
	InstanceFiles,
	InstanceFilesTag,
} from '@amberite/client-runtime/queries/content/InstanceFiles'
import { Desktop } from '@amberite/client-runtime/desktop'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { getFileExtensionIcon } from '@amberite/ui/utils/auto-icons'
import { getFileExtension, isEditableFile } from '@amberite/ui/utils/file-extensions'
import BracesIcon from '@modrinth/assets/icons/braces.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import FolderCogIcon from '@modrinth/assets/icons/folder-cog.svg?view'
import GlassesIcon from '@modrinth/assets/icons/glasses.svg?view'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import PackageOpenIcon from '@modrinth/assets/icons/package-open.svg?view'
import PaintbrushIcon from '@modrinth/assets/icons/paintbrush.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import FolderArchiveIcon from '@modrinth/assets/icons/folder-archive.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'
import { Opener } from '@rsfx/platform-tauri'

import './FileList.css'

import { MenuItem } from '../content/components/ContentRow.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { LoadFailed } from '../content/components/LoadFailed.ts'
import { upload } from '../content/upload.ts'
import {
	FileSortField,
	FileSortState,
	handleFileSort,
	initialFileSortState,
	sortFileItems,
} from './sorting.ts'

const messages = defineMessages({
	home: { id: 'files.navbar.home', defaultMessage: 'Home' },
	backToHome: { id: 'files.navbar.back-to-home', defaultMessage: 'Back to home' },
	searchFiles: { id: 'files.navbar.search-files', defaultMessage: 'Search files' },
	createNew: { id: 'files.navbar.create-new', defaultMessage: 'Create new...' },
	newFile: { id: 'files.navbar.new-file', defaultMessage: 'New file' },
	newFolder: { id: 'files.navbar.new-folder', defaultMessage: 'New folder' },
	uploadFile: { id: 'files.navbar.upload-file', defaultMessage: 'Upload file' },
	name: { id: 'files.table-header.name', defaultMessage: 'Name' },
	size: { id: 'files.table-header.size', defaultMessage: 'Size' },
	created: { id: 'files.table-header.created', defaultMessage: 'Created' },
	modified: { id: 'files.table-header.modified', defaultMessage: 'Modified' },
	itemCount: {
		id: 'files.row.item-count',
		defaultMessage: '{count, plural, one {# item} other {# items}}',
	},
	createHeader: { id: 'files.create-modal.header', defaultMessage: 'Create a {type}' },
	createButton: { id: 'files.create-modal.create-button', defaultMessage: 'Create {type}' },
	placeholderFile: { id: 'files.create-modal.placeholder-file', defaultMessage: 'e.g. config.yml' },
	placeholderFolder: {
		id: 'files.create-modal.placeholder-directory',
		defaultMessage: 'e.g. my-folder',
	},
	renameHeader: { id: 'files.rename-modal.header', defaultMessage: 'Rename {name}' },
	moveHeader: { id: 'files.move-modal.header', defaultMessage: 'Move {type}' },
	moveLabel: { id: 'files.move-modal.destination', defaultMessage: 'Folder to move it to' },
	deleteHeader: { id: 'files.delete-modal.deleting-name', defaultMessage: 'Deleting "{name}"' },
	deleteFile: {
		id: 'files.delete-modal.warning.file',
		defaultMessage: 'This file will be permanently deleted. This action cannot be undone.',
	},
	deleteFolder: {
		id: 'files.delete-modal.warning.folder',
		defaultMessage:
			'This folder and everything in it will be permanently deleted. This action cannot be undone.',
	},
	emptyTitle: { id: 'files.layout.empty-folder-title', defaultMessage: 'This folder is empty' },
	emptyDescription: {
		id: 'files.layout.empty-folder-description',
		defaultMessage: 'There are no files or folders.',
	},
	errorTitle: { id: 'files.layout.error-title', defaultMessage: 'Unable to load files' },
	saved: { id: 'files.editor.file-saved-title', defaultMessage: 'File saved' },
	openFailed: { id: 'files.editor.failed-to-open-title', defaultMessage: 'Failed to open file' },
	failed: { id: 'files.layout.action-failed', defaultMessage: 'Could not change the files' },
	unsaved: { id: 'files.layout.unsaved-changes', defaultMessage: 'You have unsaved changes.' },
	file: { id: 'files.type.file', defaultMessage: 'file' },
	folder: { id: 'files.type.folder', defaultMessage: 'folder' },
	selectedCount: { id: 'files.layout.selected-count', defaultMessage: '{count} selected' },
	selectItem: { id: 'files.row.select', defaultMessage: 'Select {name}' },
	createZip: { id: 'files.layout.create-zip', defaultMessage: 'Create ZIP' },
	zipName: { id: 'files.create-zip-modal.name-label', defaultMessage: 'Archive name' },
	zipNameInvalid: {
		id: 'files.create-zip-modal.invalid-name',
		defaultMessage: 'The archive name must be a single file name.',
	},
	deleteManyHeader: {
		id: 'files.delete-modal.deleting-many',
		defaultMessage: 'Deleting {count, plural, one {# item} other {# items}}',
	},
	deleteMany: {
		id: 'files.delete-modal.warning.many',
		defaultMessage:
			'These files and folders, and everything in them, will be permanently deleted. This action cannot be undone.',
	},
	extracted: { id: 'files.layout.extracted', defaultMessage: 'Extracted {name}' },
	conflictHeader: { id: 'files.conflict-modal.header', defaultMessage: 'Extract summary' },
	conflictWarningHeader: {
		id: 'files.conflict-modal.warning-header',
		defaultMessage: 'Files will be overwritten',
	},
	conflictWarning: {
		id: 'files.conflict-modal.overwrite-warning-instance',
		defaultMessage:
			'The following {count} files already exist in this instance, and will be overwritten if you proceed with extraction.',
	},
	conflictWarningServer: {
		id: 'files.conflict-modal.overwrite-warning',
		defaultMessage:
			'The following {count} files already exist on your server, and will be overwritten if you proceed with extraction.',
	},
	overwrite: { id: 'files.conflict-modal.overwrite-button', defaultMessage: 'Overwrite' },
	readOnlyFile: {
		id: 'files.editor.read-only',
		defaultMessage: 'This file is managed by Amberite and cannot be edited here.',
	},
})

/** A change to an instance's files. */
const FileAction = Schema.TaggedUnion({
	CreateFile: { path: Schema.String },
	CreateFolder: { path: Schema.String },
	Move: { source: Schema.String, destination: Schema.String },
	Delete: { items: Schema.Array(InstanceFileItem) },
	Extract: { path: Schema.String, name: Schema.String },
	Zip: { request: InstanceZipRequest },
	Write: { path: Schema.String, text: Schema.String },
	Upload: { folder: Schema.String, files: Schema.Array(Schema.instanceOf(File)) },
	/** Lists the folders again, changing nothing. */
	Refresh: {},
})
type FileAction = typeof FileAction.Type

const Dialog = Schema.TaggedUnion({
	None: {},
	Create: { kind: Schema.Literals(['file', 'directory']) },
	Rename: { item: InstanceFileItem },
	Move: { item: InstanceFileItem },
	Delete: { items: Schema.Array(InstanceFileItem) },
	Zip: {},
	/** A zip whose extraction would replace `files`, waiting for the user to agree. */
	Conflicts: { item: InstanceFileItem, files: Schema.Array(Schema.String) },
})
type Dialog = typeof Dialog.Type

const Editing = Schema.Struct({
	path: Schema.String,
	name: Schema.String,
	text: Schema.String,
	/** What the file held when it was last read or saved. */
	original: Schema.String,
	readOnly: Schema.Boolean,
})

/** A row held down: it drags once the pointer has moved a few pixels, and `target` is the folder row under it. */
const Drag = Schema.Struct({
	item: InstanceFileItem,
	startX: Schema.Number,
	startY: Schema.Number,
	x: Schema.Number,
	y: Schema.Number,
	started: Schema.Boolean,
	target: Schema.NullOr(Schema.String),
})
type Drag = typeof Drag.Type

const DRAG_THRESHOLD = 5

/** The path of the folder row under the point, if one is. */
const folderAt = (x: number, y: number) => {
	const row = document.elementFromPoint(x, y)?.closest('[data-file-type="directory"]')
	return row instanceof HTMLElement ? (row.dataset.filePath ?? null) : null
}

const Message = UiSchema.TaggedEnum({
	Opened: { path: Schema.String },
	Searched: { search: Schema.String },
	Sorted: { field: FileSortField },
	OpenedDialog: { dialog: Dialog },
	ClosedDialog: {},
	TypedName: { name: Schema.String },
	Submitted: {},
	ConfirmedDelete: {},
	ConfirmedOverwrite: {},
	ClickedItem: { item: InstanceFileItem },
	PressedRow: { item: InstanceFileItem, x: Schema.Number, y: Schema.Number },
	MovedPointer: { x: Schema.Number, y: Schema.Number, target: Schema.NullOr(Schema.String) },
	ReleasedPointer: {},
	CanceledPointer: {},
	ClickedDownload: { item: InstanceFileItem },
	ClickedExtract: { item: InstanceFileItem },
	CheckedExtract: { item: InstanceFileItem, conflicts: Schema.Array(Schema.String) },
	ClickedZip: { item: InstanceFileItem },
	SelectedRow: { path: Schema.String, selected: Schema.Boolean },
	SelectedAll: { paths: Schema.Array(Schema.String) },
	ClearedSelection: {},
	Read: {
		path: Schema.String,
		name: Schema.String,
		text: Schema.String,
		readOnly: Schema.Boolean,
	},
	Saved: { path: Schema.String, text: Schema.String },
	Extracted: { name: Schema.String },
	Edited: { text: Schema.String },
	ClickedSave: {},
	ClosedEditor: {},
	ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	Done: { action: Schema.String },
	Copied: { title: Schema.String },
	SettledRefresh: {},
	Failed: { title: Schema.String, reason: Schema.String },
	ClickedRefresh: {},
	ClickedOpenFolder: { path: Schema.String },
	ClickedCopy: { path: Schema.String, use: Schema.Literals(['name', 'path']) },
	Ignored: {},
})

const At = { where: Where, instanceId: Schema.String }

/** `name` inside `folder`, the instance's own folder when `""`. */
const join = (folder: string, name: string) =>
	[folder, name.replace(/^[\\/]+/, '')].filter((part) => part !== '').join('/')

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')

/** A name an archive can take in the open folder: one file name, no path. */
const zipName = (name: string) => name.trim() !== '' && !/[\\/]/.test(name) && name !== '..'

const readAll = (engine: EngineClient, instanceId: string, path: string) =>
	engine.ReadInstanceFile({ instanceId, path }).pipe(
		Stream.runCollect,
		Effect.map((chunks) => new Blob(Array.from(chunks, (chunk) => new Uint8Array(chunk)))),
	)

const run = Effect.fn('files.run')(function* (
	engine: EngineClient,
	instanceId: string,
	action: FileAction,
) {
	switch (action._tag) {
		case 'CreateFile':
			return yield* engine.WriteInstanceFile({
				instanceId,
				path: action.path,
				createOnly: true,
				bytes: new Uint8Array(),
			})
		case 'CreateFolder':
			return yield* engine.CreateInstanceDirectory({ instanceId, path: action.path })
		case 'Move':
			return yield* engine.MoveInstanceFile({ instanceId, ...action })
		case 'Delete':
			return yield* Effect.forEach(
				action.items,
				(item) =>
					engine.DeleteInstanceFile({
						instanceId,
						path: item.path,
						recursive: item.type === 'directory',
					}),
				{ discard: true },
			)
		case 'Extract':
			// The dry run before it showed the user what this replaces.
			yield* engine.ExtractInstanceZip({
				instanceId,
				path: action.path,
				target: null,
				overrideConflicts: true,
				dryRun: false,
			})
			return
		case 'Zip':
			return yield* engine.ZipInstanceFiles({ instanceId, request: action.request })
		case 'Write':
			return yield* engine.WriteInstanceFile({
				instanceId,
				path: action.path,
				createOnly: false,
				bytes: new TextEncoder().encode(action.text),
			})
		case 'Upload':
			return yield* upload(
				engine,
				instanceId,
				'files',
				action.files.map((file) => ({ path: join(action.folder, file.name), file })),
			)
		case 'Refresh':
			return
	}
})

/** Waits out the Refresh button's spinner. */
class SettleRefresh extends Command.Service<SettleRefresh>()('files/SettleRefresh', {
	args: {},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sleep('1 second').pipe(Effect.as(Message.SettledRefresh()))),
	)
}

/**
 * Copies a file's name or full path, or shows it in the system's file manager. Only an instance
 * on this computer has a folder to show; a Core's paths are the instance's own.
 */
class UseFilePath extends Command.Service<UseFilePath>()('files/UseFilePath', {
	args: {
		...At,
		path: Schema.String,
		use: Schema.Literals(['name', 'path', 'open']),
		copied: Schema.String,
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const opener = yield* Opener.Opener
			return ({ where, instanceId, path, use, copied }) =>
				Effect.gen(function* () {
					const full =
						where._tag === 'Local'
							? join(yield* desktop.GetInstancePath({ instanceId }), path)
							: path
					if (use === 'open') {
						yield* opener.revealItemInDir(full)
						return Message.Ignored()
					}
					yield* Effect.tryPromise({
						try: () =>
							navigator.clipboard.writeText(
								use === 'name' ? (path.split('/').at(-1) ?? path) : full,
							),
						catch: () => ({ message: 'The clipboard refused it.' }),
					})
					return Message.Copied({ title: copied })
				}).pipe(
					Effect.catch((error: { readonly message: string }) =>
						Effect.succeed(Message.Failed({ title: 'failed', reason: error.message })),
					),
				)
		}),
	)
}

/** Changes an instance's files, then lists its folders again. */
export class ChangeFiles extends Command.Service<ChangeFiles>()('files/ChangeFiles', {
	args: { ...At, action: FileAction },
	success: Message,
	invalidates: () => [InstanceFilesTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, action }) =>
					onEngine(where, (engine) => run(engine, instanceId, action)).pipe(
						Effect.match({
							onSuccess: () =>
								action._tag === 'Write'
									? Message.Saved({ path: action.path, text: action.text })
									: action._tag === 'Extract'
										? Message.Extracted({ name: action.name })
										: Message.Done({ action: action._tag }),
							onFailure: (error) => Message.Failed({ title: 'failed', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

const extract = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	item: InstanceFileItem,
) =>
	ChangeFiles.make({
		where,
		instanceId,
		action: { _tag: 'Extract', path: item.path, name: item.name },
	})

/** Which files extracting the zip `item` would replace, before it replaces any. */
export class CheckExtract extends Command.Service<CheckExtract>()('files/CheckExtract', {
	args: { ...At, item: InstanceFileItem },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, item }) =>
					onEngine(where, (engine) =>
						engine.ExtractInstanceZip({
							instanceId,
							path: item.path,
							target: null,
							overrideConflicts: false,
							dryRun: true,
						}),
					).pipe(
						Effect.match({
							onSuccess: (dry) =>
								Message.CheckedExtract({ item, conflicts: dry?.conflicting_files ?? [] }),
							onFailure: (error) => Message.Failed({ title: 'failed', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** A file the editor opens: no extension, or a text or code one. Anything else downloads. */
const opensAsText = (name: string) => !name.includes('.') || isEditableFile(getFileExtension(name))

/** Reads a file as text, for the editor. */
export class ReadTextFile extends Command.Service<ReadTextFile>()('files/ReadTextFile', {
	args: { ...At, path: Schema.String, name: Schema.String, readOnly: Schema.Boolean },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, path, name, readOnly }) =>
					onEngine(where, (engine) => readAll(engine, instanceId, path)).pipe(
						Effect.flatMap((blob) => Effect.promise(() => blob.text())),
						Effect.match({
							onSuccess: (text) => Message.Read({ path, name, text, readOnly }),
							onFailure: (error) => Message.Failed({ title: 'open', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Saves a file of the instance through the page's own download. */
export class DownloadFile extends Command.Service<DownloadFile>()('files/DownloadFile', {
	args: { ...At, path: Schema.String, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, path, name }) =>
					onEngine(where, (engine) => readAll(engine, instanceId, path)).pipe(
						Effect.map((blob) => {
							const url = URL.createObjectURL(blob)
							const link = Object.assign(document.createElement('a'), {
								href: url,
								download: name,
							})
							link.click()
							URL.revokeObjectURL(url)
						}),
						Effect.match({
							onSuccess: () => Message.Ignored(),
							onFailure: (error) => Message.Failed({ title: 'failed', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

const formatDate = (seconds: number) =>
	new Intl.DateTimeFormat(undefined, {
		year: '2-digit',
		month: '2-digit',
		day: '2-digit',
		hour: 'numeric',
		minute: 'numeric',
	}).format(seconds * 1000)

// The old table's columns: size shows from 640px of table width, modified from 500px, created
// from 900px.
const NAME_CELL = 'flex min-w-0 flex-[2.5_1_0%] items-center gap-3'
const SIZE_CELL = 'hidden min-w-[100px] flex-[0.5_1_0%] @[640px]:flex'
const CREATED_CELL = 'hidden min-w-[160px] flex-[0.6_1_0%] @[900px]:ml-8 @[900px]:flex'
const MODIFIED_CELL = 'hidden min-w-[160px] flex-[0.6_1_0%] @[900px]:ml-8 @[500px]:flex'

/**
 * An instance's files, wherever the instance lives: a folder at a time, with creating, renaming,
 * moving, deleting, extracting, uploading (also by drop), downloading and editing text files.
 */
export const FileList = Html.component({
	name: 'FileList',
	props: Schema.Struct({ ...At, showRefreshButton: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({
		path: Schema.String,
		search: Schema.String,
		sort: FileSortState,
		dialog: Dialog,
		name: Schema.String,
		editing: Schema.NullOr(Editing),
		/** Paths of the open folder's items picked for the selection bar. */
		selected: Schema.Array(Schema.String),
		/** The Refresh button spins for a second after a click. */
		refreshing: Schema.Boolean,
		drag: Schema.NullOr(Drag),
		/** A drag just ended, so the click that follows its release is not a click on the row. */
		dragged: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		files: {
			query: InstanceFiles,
			args: ({ props, model }) => ({
				where: props.where,
				instanceId: props.instanceId,
				path: model.path,
			}),
		},
	},
})
	.make({
		init: () => ({
			path: '',
			search: '',
			sort: initialFileSortState,
			dialog: { _tag: 'None' },
			name: '',
			editing: null,
			selected: [],
			refreshing: false,
			drag: null,
			dragged: false,
		}),
		update: {
			Opened: ($, { path }) => $.evolve({ path, search: '', editing: null, selected: [] }),
			Searched: ($, { search }) => $.evolve({ search }),
			Sorted: ($, { field }) => $.evolve({ sort: (sort) => handleFileSort(sort, field) }),
			OpenedDialog: ($, { dialog }) =>
				$.evolve({
					dialog,
					name:
						dialog._tag === 'Rename'
							? dialog.item.name
							: dialog._tag === 'Move'
								? parentOf(dialog.item.path)
								: dialog._tag === 'Zip'
									? 'archive.zip'
									: '',
				}),
			ClosedDialog: ($) => $.evolve({ dialog: { _tag: 'None' } }),
			TypedName: ($, { name }) => $.evolve({ name }),
			Submitted: ($) => {
				const { dialog, name, path, selected } = $.model
				const archive = name.toLowerCase().endsWith('.zip') ? name : `${name}.zip`
				const action: FileAction | undefined =
					dialog._tag === 'Zip'
						? zipName(name)
							? {
									_tag: 'Zip',
									request: {
										target_type: 'ManyPaths',
										parent: path,
										include: selected.map((item) => item.split('/').at(-1) ?? item),
										target: join(path, archive),
									},
								}
							: undefined
						: dialog._tag === 'Create'
							? dialog.kind === 'file'
								? { _tag: 'CreateFile', path: join(path, name) }
								: { _tag: 'CreateFolder', path: join(path, name) }
							: dialog._tag === 'Rename'
								? {
										_tag: 'Move',
										source: dialog.item.path,
										destination: join(parentOf(dialog.item.path), name),
									}
								: dialog._tag === 'Move'
									? {
											_tag: 'Move',
											source: dialog.item.path,
											destination: join(name, dialog.item.name),
										}
									: undefined
				if (action === undefined || name.trim() === '') return $.model
				return $.evolve({
					dialog: { _tag: 'None' },
					selected: dialog._tag === 'Zip' ? [] : selected,
				}).run(ChangeFiles.make({ where: $.props.where, instanceId: $.props.instanceId, action }))
			},
			ConfirmedDelete: ($) => {
				const { dialog } = $.model
				if (dialog._tag !== 'Delete') return $.model
				const gone = dialog.items.map((item) => item.path)
				return $.evolve({
					dialog: { _tag: 'None' },
					selected: (selected) => selected.filter((path) => !gone.includes(path)),
				}).run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: { _tag: 'Delete', items: dialog.items },
					}),
				)
			},
			ConfirmedOverwrite: ($) => {
				const { dialog } = $.model
				if (dialog._tag !== 'Conflicts') return $.model
				return $.evolve({ dialog: { _tag: 'None' } }).run(extract($.props, dialog.item))
			},
			PressedRow: ($, { item, x, y }) =>
				$.evolve({
					drag: { item, startX: x, startY: y, x, y, started: false, target: null },
					dragged: false,
				}),
			MovedPointer: ($, { x, y, target }) => {
				const { drag } = $.model
				if (drag === null) return $.model
				const started =
					drag.started ||
					Math.abs(x - drag.startX) >= DRAG_THRESHOLD ||
					Math.abs(y - drag.startY) >= DRAG_THRESHOLD
				return started ? $.evolve({ drag: { ...drag, started, x, y, target } }) : $.model
			},
			ReleasedPointer: ($) => {
				const { drag } = $.model
				if (drag === null) return $.model
				const { item, target } = drag
				const next = $.evolve({ drag: null, dragged: drag.started })
				const into =
					drag.started &&
					target !== null &&
					target !== item.path &&
					!(item.type === 'directory' && target.startsWith(`${item.path}/`))
				return into
					? next.run(
							ChangeFiles.make({
								where: $.props.where,
								instanceId: $.props.instanceId,
								action: { _tag: 'Move', source: item.path, destination: join(target, item.name) },
							}),
						)
					: next
			},
			CanceledPointer: ($) => $.evolve({ drag: null, dragged: $.model.drag?.started ?? false }),
			ClickedItem: ($, { item }) =>
				$.model.dragged
					? $.evolve({ dragged: false })
					: item.type === 'directory'
						? $.evolve({ path: item.path, search: '', selected: [] })
						: opensAsText(item.name)
							? $.run(
									ReadTextFile.make({
										where: $.props.where,
										instanceId: $.props.instanceId,
										path: item.path,
										name: item.name,
										readOnly: item.readOnly,
									}),
								)
							: $.run(
									DownloadFile.make({
										where: $.props.where,
										instanceId: $.props.instanceId,
										path: item.path,
										name: item.name,
									}),
								),
			ClickedDownload: ($, { item }) =>
				$.run(
					DownloadFile.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						path: item.path,
						name: item.name,
					}),
				),
			ClickedExtract: ($, { item }) =>
				$.run(CheckExtract.make({ where: $.props.where, instanceId: $.props.instanceId, item })),
			CheckedExtract: ($, { item, conflicts }) =>
				conflicts.length === 0
					? $.run(extract($.props, item))
					: $.evolve({ dialog: { _tag: 'Conflicts', item, files: conflicts } }),
			ClickedZip: ($, { item }) =>
				$.run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: { _tag: 'Zip', request: { target_type: 'Directory', path: item.path } },
					}),
				),
			SelectedRow: ($, { path, selected }) =>
				$.evolve({
					selected: (paths) => [
						...paths.filter((other) => other !== path),
						...(selected ? [path] : []),
					],
				}),
			SelectedAll: ($, { paths }) => $.evolve({ selected: paths }),
			ClearedSelection: ($) => $.evolve({ selected: [] }),
			Read: ($, { path, name, text, readOnly }) =>
				$.evolve({ editing: { path, name, text, original: text, readOnly } }),
			Edited: ($, { text }) =>
				$.evolve({ editing: (editing) => (editing === null ? null : { ...editing, text }) }),
			ClickedSave: ($) => {
				const { editing } = $.model
				if (editing === null || editing.readOnly) return $.model
				return $.run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: { _tag: 'Write', path: editing.path, text: editing.text },
					}),
				)
			},
			Saved: ($, { path, text }) =>
				$.evolve({
					editing: (editing) => (editing?.path === path ? { ...editing, original: text } : editing),
				}).send(
					Notifications,
					NotificationChange.Added({
						notification: { title: $.reads.intl.formatMessage(messages.saved), type: 'success' },
					}),
				),
			Extracted: ($, { name }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.extracted, { name }),
							type: 'success',
						},
					}),
				),
			ClosedEditor: ($) => $.evolve({ editing: null }),
			ChoseFiles: ($, { files }) =>
				files.length === 0
					? $.model
					: $.run(
							ChangeFiles.make({
								where: $.props.where,
								instanceId: $.props.instanceId,
								action: { _tag: 'Upload', folder: $.model.path, files },
							}),
						),
			Done: ($) => $.model,
			Failed: ($, { title, reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(
								title === 'open' ? messages.openFailed : messages.failed,
							),
							text: reason,
							type: 'error',
						},
					}),
				),
			ClickedRefresh: ($) =>
				$.evolve({ refreshing: true })
					.run(
						ChangeFiles.make({
							where: $.props.where,
							instanceId: $.props.instanceId,
							action: { _tag: 'Refresh' },
						}),
					)
					.run(SettleRefresh.make({})),
			SettledRefresh: ($) => $.evolve({ refreshing: false }),
			Copied: ($, { title }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, type: 'success' } }),
				),
			ClickedOpenFolder: ($, { path }) =>
				$.run(
					UseFilePath.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						path,
						use: 'open',
						copied: '',
					}),
				),
			ClickedCopy: ($, { path, use }) =>
				$.run(
					UseFilePath.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						path,
						use,
						copied: $.reads.intl.formatMessage(
							use === 'name' ? commonMessages.copiedFilenameLabel : commonMessages.copiedPathLabel,
						),
					}),
				),
			Ignored: ($) => $.model,
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const segments = model.path === '' ? [] : model.path.split('/')
			const shown = AsyncResult.isSuccess(h.queries.files)
				? sortFileItems(
						h.queries.files.value.filter((item) =>
							item.name.toLowerCase().includes(model.search.toLowerCase()),
						),
						model.sort,
					)
				: []
			const selected = shown.filter((item) => model.selected.includes(item.path))
			const allSelected = shown.length > 0 && selected.length === shown.length
			const { dialog } = model
			const deleting = dialog._tag === 'Delete' ? dialog.items : []
			const [onlyDeleting] = deleting
			return h.div.class('flex flex-col gap-4 pb-6').children(
				// The old App fades the whole tab in, its bar too, not only the rows.
				ReadyTransition(h, {
					key: 'ready',
					pending: AsyncResult.isInitial(h.queries.files),
					content: h.div.class('flex flex-col gap-4').children(
						Navbar(
							h,
							intl,
							model.search,
							segments,
							model.editing?.name,
							h.props.showRefreshButton === true,
							model.refreshing,
						),
						model.editing !== null
							? Editor(h, intl, model.editing)
							: FileDrop(h, {
									key: 'drop',
									props: { multiple: true },
									onEmit: {
										Picked: ({ files }) => Message.ChoseFiles({ files }),
										Rejected: () => undefined,
									},
									view: (drop) =>
										drop
											.root(
												h.div.class(
													'@container relative flex flex-col overflow-clip rounded-xl border border-solid border-surface-4 shadow-sm data-[drag-over]:border-brand',
												),
											)
											.children(
												h.div
													.class(
														'flex h-12 w-full select-none items-center justify-between gap-4 bg-surface-3 pl-3 pr-4 font-medium',
													)
													.children(
														h.div.class(NAME_CELL).children(
															Checkbox(h, {
																key: 'select-all',
																value: allSelected,
																indeterminate: !allSelected && selected.length > 0,
																description: intl.formatMessage(commonMessages.selectAllLabel),
																onInput: (all) =>
																	Message.SelectedAll({
																		paths: all ? shown.map((item) => item.path) : [],
																	}),
															}),
															SortHeader(h, intl.formatMessage(messages.name), 'name', model.sort),
														),
														SortHeader(
															h,
															intl.formatMessage(messages.size),
															'size',
															model.sort,
															SIZE_CELL,
														),
														SortHeader(
															h,
															intl.formatMessage(messages.created),
															'created',
															model.sort,
															CREATED_CELL,
														),
														SortHeader(
															h,
															intl.formatMessage(messages.modified),
															'modified',
															model.sort,
															MODIFIED_CELL,
														),
														h.span
															.class(
																'min-w-[51px] shrink-0 text-nowrap text-right font-semibold text-secondary @[900px]:ml-8',
															)
															.children(intl.formatMessage(commonMessages.actionsLabel)),
													),
												AsyncResult.match(h.queries.files, {
													onInitial: () => h.div.class('h-24'),
													onFailure: ({ cause }) =>
														LoadFailed(
															h,
															intl,
															h.props.where,
															intl.formatMessage(messages.errorTitle),
															cause,
														),
													onSuccess: () =>
														shown.length === 0
															? EmptyState(h, {
																	type: 'empty-inbox',
																	heading: intl.formatMessage(messages.emptyTitle),
																	description: intl.formatMessage(messages.emptyDescription),
																	hidePattern: true,
																})
															: h.div
																	.class('flex flex-col')
																	.children(
																		shown.map((item, index) =>
																			Row(
																				h,
																				intl,
																				item,
																				model.selected.includes(item.path),
																				index,
																				h.props.where._tag === 'Local',
																				model.drag,
																			),
																		),
																	),
												}),
											),
								}),
					),
				}),
				model.editing === null && selected.length > 0 && SelectionBar(h, intl, selected),
				model.drag !== null &&
					model.drag.started &&
					h.div
						.key('drag-ghost')
						.class(
							'pointer-events-none fixed z-[99999] flex max-w-[500px] items-center gap-3 truncate rounded-lg bg-bg-raised p-3 font-bold text-contrast shadow-lg',
						)
						.style({
							left: `${model.drag.x}px`,
							top: `${model.drag.y - 10}px`,
							transform: 'translate(-50%, -100%)',
						})
						.children(model.drag.item.name),
				CreateOrRename(h, intl, dialog, model.name),
				ConfirmModal(h, {
					key: 'delete',
					props: {
						open: dialog._tag === 'Delete',
						title:
							deleting.length === 1 && onlyDeleting !== undefined
								? intl.formatMessage(messages.deleteHeader, { name: onlyDeleting.name })
								: intl.formatMessage(messages.deleteManyHeader, { count: deleting.length }),
						description: intl.formatMessage(
							deleting.length > 1
								? messages.deleteMany
								: onlyDeleting?.type === 'directory'
									? messages.deleteFolder
									: messages.deleteFile,
						),
						proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDelete(),
						Hide: () => Message.ClosedDialog(),
						AfterHide: () => undefined,
					},
				}),
				Conflicts(h, intl, h.props.where, dialog._tag === 'Conflicts' ? dialog.files : null),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				InstanceFiles.layer,
				ChangeFiles.layer,
				SettleRefresh.layer,
				UseFilePath.layer,
				CheckExtract.layer,
				ReadTextFile.layer,
				DownloadFile.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

/**
 * Breadcrumbs too long for the bar fade at the edges, and drift to the end and back while the
 * pointer is over them. After the pointer leaves, the drift finishes its round first. The state
 * sits in data attributes (`data-overflowing`, `data-scrolling`) that FileList.css reads.
 */
export const BreadcrumbMarquee = Mount.make('BreadcrumbMarquee', {}, (outer: HTMLElement) =>
	Effect.suspend(() => {
		const inner = outer.firstElementChild
		if (!(inner instanceof HTMLElement)) return Effect.never.pipe(Effect.as(Component.noop))
		let hovered = false
		let stopping = false
		const measure = () => {
			const overflow = inner.scrollWidth - outer.clientWidth
			if (overflow > 0) {
				outer.dataset.overflowing = ''
				outer.style.setProperty('--scroll-distance', `-${overflow + 12}px`)
			} else {
				delete outer.dataset.overflowing
				outer.style.removeProperty('--scroll-distance')
			}
		}
		const enter = () => {
			hovered = true
			stopping = false
			if ('overflowing' in outer.dataset) outer.dataset.scrolling = ''
		}
		const leave = () => {
			hovered = false
			if ('scrolling' in outer.dataset) stopping = true
		}
		const iteration = () => {
			if (stopping && !hovered) {
				delete outer.dataset.scrolling
				stopping = false
			}
		}
		const resize = new ResizeObserver(measure)
		resize.observe(outer)
		resize.observe(inner)
		// A folder opened or left changes the width after the next frame.
		const children = new MutationObserver(() => requestAnimationFrame(measure))
		children.observe(inner, { childList: true })
		outer.addEventListener('mouseenter', enter)
		outer.addEventListener('mouseleave', leave)
		inner.addEventListener('animationiteration', iteration)
		measure()
		return Effect.never.pipe(
			Effect.as(Component.noop),
			Effect.ensuring(
				Effect.sync(() => {
					resize.disconnect()
					children.disconnect()
					outer.removeEventListener('mouseenter', enter)
					outer.removeEventListener('mouseleave', leave)
					inner.removeEventListener('animationiteration', iteration)
				}),
			),
		)
	}),
)

/**
 * Home, the folders down to the one open, search and the create menu. Below 800px search
 * gets a full-width row of its own, as the old FileNavbar did.
 */
const Navbar = (
	h: H,
	intl: VIntl,
	search: string,
	segments: ReadonlyArray<string>,
	editing: string | undefined,
	showRefreshButton: boolean,
	refreshing: boolean,
) =>
	h.header.class('@container flex flex-wrap items-center gap-x-2 gap-y-4').children(
		h.nav.class('flex min-w-0 flex-1 items-center gap-1 text-contrast').children(
			IconButton(h, { label: intl.formatMessage(messages.backToHome) })
				.class('mr-2 bg-surface-4')
				.on('click', Message.Opened({ path: '' }))
				.children(HomeIcon(h)),
			h.div
				.class('breadcrumbs flex min-w-0 flex-shrink items-center overflow-hidden')
				.onMount(BreadcrumbMarquee())
				.children(
					h.div.class('relative flex w-fit items-center').children(
						segments.map((segment, index) =>
							h.span
								.key(`${index}:${segment}`)
								.class('breadcrumb flex shrink-0 items-center')
								.children(
									Button(h, { type: 'quiet' })
										.class(
											index === segments.length - 1 && editing === undefined && '!text-contrast',
										)
										.on('click', Message.Opened({ path: segments.slice(0, index + 1).join('/') }))
										.children(segment),
									(index < segments.length - 1 || editing !== undefined) &&
										ChevronRightIcon(h).class('size-4 text-secondary'),
								),
						),
					),
				),
			editing !== undefined && h.span.class('px-2 font-semibold').children(editing),
		),
		editing === undefined &&
			Input(h, {
				key: 'search',
				value: search,
				icon: SearchIcon,
				type: 'search',
				size: 'medium',
				wrapperClass: 'order-first w-full @[800px]:order-none @[800px]:w-[280px]',
				placeholder: intl.formatMessage(messages.searchFiles),
				onInput: (value) => Message.Searched({ search: String(value ?? '') }),
			}),
		editing === undefined &&
			h.div.class('flex shrink-0 items-center gap-2').children(
				showRefreshButton &&
					Button(h, { type: 'outlined', size: 'lg', disabled: refreshing })
						.on('click', Message.ClickedRefresh())
						.children(
							RefreshCwIcon(h).class('h-5 w-5 transition-transform', refreshing && 'animate-spin'),
							intl.formatMessage(commonMessages.refreshButton),
						),
				FileDrop(h, {
					key: 'upload',
					props: { multiple: true },
					onEmit: {
						Picked: ({ files }) => Message.ChoseFiles({ files }),
						Rejected: () => undefined,
					},
					view: (drop) =>
						drop.root(h.div.class('contents')).children(
							FloatingMenu(h, {
								key: 'create',
								props: {
									label: intl.formatMessage(messages.createNew),
									align: 'end',
									closeOnClick: true,
									class:
										'button-frame--outlined inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border-0 bg-button-bg px-2.5 text-base font-medium text-contrast [&>svg]:size-5 [&>svg]:text-primary',
								},
								slots: {
									default: [PlusIcon(h), DropdownIcon(h)],
									popper: h.div.class('flex flex-col gap-1 p-1').children(
										MenuItem(h)
											.on(
												'click',
												Message.OpenedDialog({ dialog: { _tag: 'Create', kind: 'file' } }),
											)
											.children(BoxIcon(h).class('size-5'), intl.formatMessage(messages.newFile)),
										MenuItem(h)
											.on(
												'click',
												Message.OpenedDialog({ dialog: { _tag: 'Create', kind: 'directory' } }),
											)
											.children(
												FolderIcon(h).class('size-5'),
												intl.formatMessage(messages.newFolder),
											),
										drop
											.trigger(MenuItem(h))
											.children(
												UploadIcon(h).class('size-5'),
												intl.formatMessage(messages.uploadFile),
											),
									),
								},
							}),
						),
				}),
			),
	)

const SortHeader = (
	h: H,
	label: string,
	field: FileSortField,
	sort: FileSortState,
	cell?: string,
) =>
	h.button
		.attr('type', 'button')
		.attr(
			'aria-sort',
			sort.sortField === field ? (sort.sortDesc ? 'descending' : 'ascending') : 'none',
		)
		.class(
			'cursor-pointer appearance-none items-center justify-start gap-1 truncate border-0 bg-transparent p-0 text-left font-semibold text-secondary hover:text-primary',
			cell ?? 'flex',
			sort.sortField === field && '!text-contrast',
		)
		.on('click', Message.Sorted({ field }))
		.children(
			h.span.children(label),
			sort.sortField === field &&
				(sort.sortDesc ? ChevronDownIcon : ChevronUpIcon)(h)
					.class('h-4 w-4')
					.attr('aria-hidden', 'true'),
		)

const folderIcon = (name: string) =>
	name === 'config'
		? FolderCogIcon
		: name === 'world' || name === 'saves'
			? GlobeIcon
			: name === 'mods'
				? BoxIcon
				: name === 'resourcepacks'
					? PaintbrushIcon
					: name === 'shaderpacks'
						? GlassesIcon
						: name === 'datapacks'
							? BracesIcon
							: FolderIcon

/** One divider between the groups of a row's menu. */
const Divider = (h: H) => h.div.class('my-1 h-px bg-surface-5').attr('aria-hidden', 'true')

const Row = (
	h: H,
	intl: VIntl,
	item: InstanceFileItem,
	selected: boolean,
	index: number,
	local: boolean,
	drag: Drag | null,
) => {
	const dragging = drag?.started === true
	const isSource = dragging && drag.item.path === item.path
	const isDropTarget = dragging && item.type === 'directory' && drag.target === item.path
	const formatBytes = useFormatBytes(intl)
	const zip = item.name.toLowerCase().endsWith('.zip')
	const opens = item.type === 'directory' || opensAsText(item.name)
	const entry = (icon: typeof FileIcon, label: string) =>
		MenuItem(h).children(icon(h).class('size-5'), label)
	const actions = [
		entry(ClipboardCopyIcon, intl.formatMessage(commonMessages.copyFilenameButton)).on(
			'click',
			Message.ClickedCopy({ path: item.path, use: 'name' }),
		),
		entry(ClipboardCopyIcon, intl.formatMessage(commonMessages.copyFullPathButton)).on(
			'click',
			Message.ClickedCopy({ path: item.path, use: 'path' }),
		),
		local &&
			entry(FolderIcon, intl.formatMessage(commonMessages.openInFolderButton)).on(
				'click',
				Message.ClickedOpenFolder({ path: item.path }),
			),
		Divider(h),
		zip &&
			entry(PackageOpenIcon, intl.formatMessage(commonMessages.extractButton)).on(
				'click',
				Message.ClickedExtract({ item }),
			),
		zip && Divider(h),
		item.type === 'directory' &&
			entry(FolderArchiveIcon, intl.formatMessage(messages.createZip)).on(
				'click',
				Message.ClickedZip({ item }),
			),
		item.type === 'directory' && Divider(h),
		!item.readOnly &&
			entry(EditIcon, intl.formatMessage(commonMessages.renameButton)).on(
				'click',
				Message.OpenedDialog({ dialog: { _tag: 'Rename', item } }),
			),
		!item.readOnly &&
			entry(RightArrowIcon, intl.formatMessage(commonMessages.moveButton)).on(
				'click',
				Message.OpenedDialog({ dialog: { _tag: 'Move', item } }),
			),
		item.type === 'file' &&
			entry(DownloadIcon, intl.formatMessage(commonMessages.downloadButton)).on(
				'click',
				Message.ClickedDownload({ item }),
			),
		!item.readOnly &&
			entry(TrashIcon, intl.formatMessage(commonMessages.deleteLabel))
				.class('!text-red')
				.on('click', Message.OpenedDialog({ dialog: { _tag: 'Delete', items: [item] } })),
	].filter((action) => action !== false)
	const icon =
		item.type === 'directory'
			? folderIcon(item.name)
			: getFileExtensionIcon(getFileExtension(item.name))
	// The whole row opens the item. The checkbox and the menu sit in guards that send nothing:
	// the host gives an event only to the innermost handler, so the row never sees it.
	const guard = (classes: string) =>
		h.div
			.class(classes)
			.on('click', () => undefined)
			.on('pointerdown', () => undefined)
	return h.div
		.key(item.path)
		.attr('role', 'button')
		.attr('tabindex', '0')
		.attr('data-file-path', item.path)
		.attr('data-file-type', item.type)
		.class(
			'group m-0 flex w-full select-none items-center justify-between gap-4 overflow-hidden border-0 border-t border-solid border-surface-4 py-3 pl-3 pr-4 transition-colors duration-100 focus:!outline-none',
			isDropTarget
				? '!bg-brand-highlight'
				: selected
					? 'bg-surface-2.5'
					: index % 2 === 0
						? 'bg-surface-2'
						: 'bg-surface-1.5',
			isSource && 'opacity-50',
			opens && 'cursor-pointer hover:bg-surface-2.5',
		)
		.on('keydown', ({ key }) => (key === 'Enter' ? Message.ClickedItem({ item }) : undefined))
		.on('click', Message.ClickedItem({ item }))
		.on(
			'pointerdown',
			({ button, x, y }) =>
				button === 0 && !item.readOnly ? Message.PressedRow({ item, x, y }) : undefined,
			{ capturePointer: true },
		)
		.on('pointermove', ({ x, y }) =>
			drag === null ? undefined : Message.MovedPointer({ x, y, target: folderAt(x, y) }),
		)
		.on('pointerup', () => (drag === null ? undefined : Message.ReleasedPointer()))
		.on('pointercancel', () => (drag === null ? undefined : Message.CanceledPointer()))
		.children(
			h.div.class(NAME_CELL, 'pointer-events-none truncate').children(
				guard('pointer-events-auto flex').children(
					Checkbox(h, {
						key: `select:${item.path}`,
						value: selected,
						description: intl.formatMessage(messages.selectItem, { name: item.name }),
						onInput: (selected) => Message.SelectedRow({ path: item.path, selected }),
					}),
				),
				h.div
					.class('flex size-5 items-center justify-center')
					.children(icon(h).class('size-5 group-hover:text-contrast group-focus:text-contrast')),
				h.span
					.class('truncate group-hover:text-contrast group-focus:text-contrast')
					.children(item.name),
			),
			h.span
				.class(SIZE_CELL, 'block text-nowrap text-sm text-secondary')
				.children(
					item.type === 'directory'
						? intl.formatMessage(messages.itemCount, { count: item.count ?? 0 })
						: item.size === null
							? ''
							: formatBytes(item.size),
				),
			h.span
				.class(CREATED_CELL, 'block text-nowrap text-sm text-secondary')
				.children(formatDate(item.created)),
			h.span
				.class(MODIFIED_CELL, 'block text-nowrap text-sm text-secondary')
				.children(formatDate(item.modified)),
			guard('grid min-w-[51px] shrink-0 items-center justify-items-end @[900px]:ml-8').children(
				h.span
					.attr('aria-hidden', 'true')
					.class('invisible col-start-1 row-start-1 text-nowrap font-semibold')
					.children(intl.formatMessage(commonMessages.actionsLabel)),
				FloatingMenu(h, {
					key: `more:${item.path}`,
					props: {
						label: intl.formatMessage(commonMessages.actionsLabel),
						align: 'end',
						closeOnClick: true,
						class:
							'button-frame--quiet col-start-1 row-start-1 inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-primary hover:bg-button-bg',
					},
					slots: {
						default: MoreVerticalIcon(h).class('size-5'),
						popper: h.div.class('flex min-w-48 flex-col gap-1 p-1').children(actions),
					},
				}),
			),
		)
}

/** One modal for naming a new file or folder, renaming, and picking where to move. */
const CreateOrRename = (h: H, intl: VIntl, dialog: Dialog, name: string) => {
	const open =
		dialog._tag === 'Create' ||
		dialog._tag === 'Rename' ||
		dialog._tag === 'Move' ||
		dialog._tag === 'Zip'
	const kind =
		dialog._tag === 'Create'
			? dialog.kind
			: dialog._tag === 'Rename' || dialog._tag === 'Move'
				? dialog.item.type
				: 'file'
	const type = intl.formatMessage(kind === 'directory' ? messages.folder : messages.file)
	const header =
		dialog._tag === 'Zip'
			? intl.formatMessage(messages.createZip)
			: dialog._tag === 'Rename'
				? intl.formatMessage(messages.renameHeader, { name: dialog.item.name })
				: dialog._tag === 'Move'
					? intl.formatMessage(messages.moveHeader, { type })
					: intl.formatMessage(messages.createHeader, { type })
	const submit =
		dialog._tag === 'Zip'
			? intl.formatMessage(messages.createZip)
			: dialog._tag === 'Create'
				? intl.formatMessage(messages.createButton, { type })
				: dialog._tag === 'Move'
					? intl.formatMessage(commonMessages.moveButton)
					: intl.formatMessage(commonMessages.renameButton)
	return NewModal(h, {
		key: 'name',
		props: { open, header, maxWidth: '500px', width: '500px' },
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.form
				.class('flex flex-col gap-4')
				.on('submit', Message.Submitted())
				.children(
					(dialog._tag === 'Move' || dialog._tag === 'Zip') &&
						h.label
							.class('font-semibold text-contrast')
							.children(
								intl.formatMessage(dialog._tag === 'Zip' ? messages.zipName : messages.moveLabel),
							),
					Input(h, {
						key: 'name-input',
						value: name,
						placeholder:
							dialog._tag === 'Create'
								? intl.formatMessage(
										dialog.kind === 'file' ? messages.placeholderFile : messages.placeholderFolder,
									)
								: undefined,
						onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
					}),
					h.div.class('flex justify-end gap-2').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.ClosedDialog())
							.children(intl.formatMessage(commonMessages.cancelButton)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							nativeType: 'submit',
							disabled: name.trim() === '' || (dialog._tag === 'Zip' && !zipName(name)),
						}).children(submit),
					),
					dialog._tag === 'Zip' &&
						name.trim() !== '' &&
						!zipName(name) &&
						h.p.class('m-0 text-red').children(intl.formatMessage(messages.zipNameInvalid)),
				),
		},
	})
}

/** A text file open for editing in place of the folder. */
const Editor = (h: H, intl: VIntl, editing: typeof Editing.Type) =>
	h.div.class('flex flex-col gap-2').children(
		h.div.class('flex items-center justify-between gap-2').children(
			h.span
				.class('text-secondary')
				.children(
					editing.readOnly
						? intl.formatMessage(messages.readOnlyFile)
						: editing.text !== editing.original
							? intl.formatMessage(messages.unsaved)
							: '',
				),
			h.div.class('flex gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.ClosedEditor())
					.children(intl.formatMessage(commonMessages.closeButton)),
				Button(h, {
					type: 'colored',
					color: 'brand',
					disabled: editing.readOnly || editing.text === editing.original,
				})
					.on('click', Message.ClickedSave())
					.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
			),
		),
		h.textarea
			.attr('spellcheck', 'false')
			.attr('aria-label', editing.name)
			.prop('readOnly', editing.readOnly)
			.class(
				'h-[60vh] w-full resize-none rounded-xl border border-solid border-surface-4 bg-surface-2 p-4 font-mono text-sm text-contrast',
			)
			.prop('value', editing.text)
			.on('input', ({ value }) => Message.Edited({ text: value })),
	)

/** The bar of actions on the selected items, pinned to the bottom of the window. */
const SelectionBar = (h: H, intl: VIntl, selected: ReadonlyArray<InstanceFileItem>) =>
	h.div
		.class(
			'fixed bottom-0 left-[var(--left-bar-width,4rem)] right-[var(--right-bar-width,0px)] z-20 p-4',
		)
		.children(
			h.div
				.attr('role', 'toolbar')
				.attr('aria-label', intl.formatMessage(commonMessages.selectionActionsLabel))
				.class(
					'mx-auto flex max-w-[760px] items-center gap-1.5 rounded-xl border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)]',
				)
				.children(
					h.span
						.class('px-3 py-2 text-base font-semibold text-contrast tabular-nums')
						.children(intl.formatMessage(messages.selectedCount, { count: selected.length })),
					h.div.class('mx-0.5 h-6 w-px bg-surface-5'),
					Button(h, { type: 'quiet' })
						.on('click', Message.ClearedSelection())
						.children(XIcon(h), intl.formatMessage(commonMessages.clearButton)),
					h.div.class('ml-auto flex items-center gap-0.5').children(
						Button(h, { type: 'quiet' })
							.on('click', Message.OpenedDialog({ dialog: { _tag: 'Zip' } }))
							.children(FolderArchiveIcon(h), intl.formatMessage(messages.createZip)),
						h.div.class('mx-1 h-6 w-px bg-surface-5'),
						Button(h, {
							type: 'quiet',
							color: 'red',
							disabled: selected.some((item) => item.readOnly),
						})
							.on('click', Message.OpenedDialog({ dialog: { _tag: 'Delete', items: selected } }))
							.children(TrashIcon(h), intl.formatMessage(commonMessages.deleteLabel)),
					),
				),
		)

/** The files extracting a zip would replace, for the user to agree to before it does. */
const Conflicts = (h: H, intl: VIntl, where: Where, files: ReadonlyArray<string> | null) =>
	NewModal(h, {
		key: 'conflicts',
		props: {
			open: files !== null,
			header: intl.formatMessage(messages.conflictHeader),
			maxWidth: '500px',
			width: '500px',
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-4').children(
				Admonition(h, {
					type: 'warning',
					header: intl.formatMessage(messages.conflictWarningHeader),
					body: intl.formatMessage(
						where._tag === 'Core' ? messages.conflictWarningServer : messages.conflictWarning,
						{ count: files?.length ?? 0 },
					),
				}),
				h.ul
					.class('m-0 flex max-h-64 flex-col gap-1 overflow-y-auto p-0')
					.children(
						(files ?? []).map((file) =>
							h.li.key(file).class('list-none truncate text-sm text-contrast').children(file),
						),
					),
				h.div
					.class('flex justify-end gap-2')
					.children(
						Button(h, { type: 'outlined' })
							.on('click', Message.ClosedDialog())
							.children(intl.formatMessage(commonMessages.cancelButton)),
						Button(h, { type: 'colored', color: 'brand' })
							.on('click', Message.ConfirmedOverwrite())
							.children(intl.formatMessage(messages.overwrite)),
					),
			),
		},
	})
