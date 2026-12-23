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
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { getFileExtensionIcon } from '@amberite/ui/utils/auto-icons'
import { getFileExtension, isEditableFile } from '@amberite/ui/utils/file-extensions'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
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
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import FolderArchiveIcon from '@modrinth/assets/icons/folder-archive.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Query, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'
import { Opener } from '@rsfx/platform-tauri'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { LoadFailed } from '../content/components/LoadFailed.ts'
import { upload } from '../content/upload.ts'
import { AppRoute } from '../routes.ts'
import { FileToolbar } from './FileToolbar.ts'
import {
	FileSortField,
	FileSortState,
	handleFileSort,
	initialFileSortState,
	sortFileItems,
} from './sorting.ts'

const messages = defineMessages({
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
	errorMessage: { id: 'files.layout.error-message', defaultMessage: 'The folder may not exist.' },
	tryAgain: { id: 'files.error.try-again', defaultMessage: 'Try again' },
	goToHome: { id: 'files.error.go-to-home', defaultMessage: 'Go to home folder' },
	managedContent: {
		id: 'instance.files.managed-content-read-only',
		defaultMessage: 'Manage your installed content via the Content tab',
	},
	unsavedHeader: { id: 'files.unsaved-changes-modal.header', defaultMessage: 'Unsaved changes' },
	unsavedBody: {
		id: 'files.unsaved-changes-modal.body',
		defaultMessage:
			'You have unsaved changes that will be lost if you leave. Would you like to save before leaving?',
	},
	discard: { id: 'files.unsaved-changes-modal.discard', defaultMessage: 'Discard' },
	saved: { id: 'files.editor.file-saved-title', defaultMessage: 'File saved' },
	openFailed: { id: 'files.editor.failed-to-open-title', defaultMessage: 'Failed to open file' },
	failed: { id: 'files.layout.action-failed', defaultMessage: 'Could not change the files' },
	unsaved: { id: 'files.layout.unsaved-changes', defaultMessage: 'You have unsaved changes.' },
	file: { id: 'files.type.file', defaultMessage: 'file' },
	folder: { id: 'files.type.folder', defaultMessage: 'folder' },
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
	overwrittenCount: {
		id: 'files.conflict-modal.overwritten-count',
		defaultMessage: '{count} overwritten',
	},
	checkingConflicts: {
		id: 'files.conflict-modal.checking-conflicts',
		defaultMessage: 'Checking for conflicting files…',
	},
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

/** The open file as edited here. */
const Editing = Schema.Struct({
	path: Schema.String,
	text: Schema.String,
	/** What the file held when it was last read or saved. */
	original: Schema.String,
})

/** A move away from a file with unsaved changes, held until the user says what happens to them. */
const Leaving = Schema.Struct({
	attempt: Router.Attempt,
	/** The user chose to save, so the move goes on once the file is written. */
	saving: Schema.Boolean,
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
	/** The URL names another folder or file, such as after Back. */
	Arrived: { path: Schema.String, editing: Schema.NullOr(Schema.String), index: Schema.Int },
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	StuckHeader: { stuck: Schema.Boolean },
	TriedToLeave: { attempt: Router.Attempt },
	CanceledLeave: {},
	DiscardedChanges: {},
	SavedBeforeLeaving: {},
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
	/** Looking for conflicts takes long enough to say so. */
	CheckingTookLong: {},
	CheckExtractFailed: { path: Schema.String, reason: Schema.String },
	ClickedZip: { item: InstanceFileItem },
	SelectedRow: { path: Schema.String, selected: Schema.Boolean },
	SelectedAll: { paths: Schema.Array(Schema.String) },
	ClearedSelection: {},
	Read: { path: Schema.String, text: Schema.String },
	Saved: { path: Schema.String, text: Schema.String },
	Extracted: { name: Schema.String },
	Edited: { text: Schema.String },
	ClickedSave: {},
	ClickedReset: {},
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

/** The open folder and file, as the URL names them. */
export const FilesPlace = Schema.Struct({
	path: Schema.optional(Schema.String),
	editing: Schema.optional(Schema.String),
})
export type FilesPlace = typeof FilesPlace.Type

/** `name` inside `folder`, the instance's own folder when `""`. */
const join = (folder: string, name: string) =>
	[folder, name.replace(/^[\\/]+/, '')].filter((part) => part !== '').join('/')

const nameOf = (path: string) => path.split('/').at(-1) ?? path

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')

/** The route of a folder, or of a file open in it, so Back and a reload come to the same place. */
const routeTo = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	path: string,
	editing?: string,
): typeof AppRoute.Type => ({
	_tag: where._tag === 'Local' ? 'InstanceFiles' : 'ServerManageFiles',
	params: { id: instanceId },
	search: {
		...(path === '' ? {} : { path }),
		...(editing === undefined ? {} : { editing }),
	},
})

const open = (...to: Parameters<typeof routeTo>) =>
	Router.push(AppRoute, routeTo(...to)).pipe(Command.asNoop)

/** Puts an open file back in the URL after the browser went elsewhere in this page. */
const stay = (...to: Parameters<typeof routeTo>) => {
	const [, path, editing] = to
	return Router.patchSearch(
		AppRoute,
		routeTo(...to),
		{ path: path === '' ? undefined : path, editing },
		{ history: 'push' },
	).pipe(Command.asNoop)
}

/**
 * Whether the Content tab owns the folder, so nothing can be added to it here. A listing says this
 * of its entries, not of itself. A server's files are all its own.
 */
const isContentFolder = (where: Where, path: string) =>
	where._tag === 'Local' && path.split('/')[0]?.toLowerCase() === 'mods'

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

const isUnsaved = (editing: typeof Editing.Type | null) =>
	editing !== null && editing.text !== editing.original

const write = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	{ path, text }: typeof Editing.Type,
) => ChangeFiles.make({ where, instanceId, action: { _tag: 'Write', path, text } })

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
							onFailure: (error) =>
								Message.CheckExtractFailed({ path: item.path, reason: error.message }),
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
	args: { ...At, path: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, path }) =>
					onEngine(where, (engine) => readAll(engine, instanceId, path)).pipe(
						Effect.flatMap((blob) => Effect.promise(() => blob.text())),
						Effect.match({
							onSuccess: (text) => Message.Read({ path, text }),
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

/** The name of an instance's own folder on this computer. A Core tells no paths of its machine. */
class RootFolder extends Query.Service<RootFolder>()('files/RootFolder', {
	args: At,
	success: Schema.NullOr(Schema.String),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ where, instanceId }) =>
					where._tag === 'Core'
						? Effect.succeed(null)
						: desktop.GetInstancePath({ instanceId }).pipe(
								Effect.map((path) => path.split(/[\\/]/).findLast((part) => part !== '') ?? null),
								Effect.orElseSucceed(() => null),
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
const NAME_CELL = 'flex min-w-0 flex-[2.5_1_0%] items-center gap-4'
const SIZE_CELL = 'hidden min-w-[100px] flex-[0.5_1_0%] @[640px]:flex'
const CREATED_CELL = 'hidden min-w-[160px] flex-[0.6_1_0%] @[900px]:ml-8 @[900px]:flex'
const MODIFIED_CELL = 'hidden min-w-[160px] flex-[0.6_1_0%] @[900px]:ml-8 @[500px]:flex'
const BODY = 'border-0 border-t border-solid border-surface-4 bg-surface-2'

const ADD_MENU = 'add'

/**
 * An instance's files, wherever the instance lives: a folder at a time, with creating, renaming,
 * moving, deleting, extracting, uploading (also by drop), downloading and editing text files.
 */
export const FileList = Html.component({
	name: 'FileList',
	props: Schema.Struct({
		...At,
		...FilesPlace.fields,
		showRefreshButton: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		path: Schema.String,
		search: Schema.String,
		sort: FileSortState,
		dialog: Dialog,
		/** The zip being checked for files its extraction would replace, until the user gives up. */
		checking: Schema.NullOr(Schema.Struct({ path: Schema.String, slow: Schema.Boolean })),
		name: Schema.String,
		/** The path of the open file, and what it holds once read. */
		opened: Schema.NullOr(Schema.String),
		editing: Schema.NullOr(Editing),
		leaving: Schema.NullOr(Leaving),
		/** The one open menu: a row's by its path, or the upload button's. */
		menu: Schema.NullOr(Schema.String),
		stuck: Schema.Boolean,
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
		root: {
			query: RootFolder,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
	},
	// The URL says what to open, and a file's text is too much to keep in the history.
	restore: false,
})
	.make({
		init: ($) => {
			const { where, instanceId, path = '', editing } = $.props
			const start = $.set({
				path,
				search: '',
				sort: initialFileSortState,
				dialog: { _tag: 'None' },
				checking: null,
				name: '',
				opened: editing ?? null,
				editing: null,
				leaving: null,
				menu: null,
				stuck: false,
				selected: [],
				refreshing: false,
				drag: null,
				dragged: false,
			})
			return editing === undefined
				? start
				: start.run(ReadTextFile.make({ where, instanceId, path: editing }))
		},
		update: {
			Opened: ($, { path }) =>
				path === $.model.path && $.model.opened === null ? $.model : $.run(open($.props, path)),
			Arrived: ($, { path, editing, index }) => {
				const { where, instanceId } = $.props
				const elsewhere = path !== $.model.path
				// The block doesn't stop the browser's own Back within this page, so the file goes
				// back into the URL and the move waits like any other.
				if (isUnsaved($.model.editing)) {
					if (!elsewhere && editing === $.model.opened) return $.model
					return $.evolve({
						leaving: { attempt: { _tag: 'Go', index }, saving: false },
					}).run(stay($.props, $.model.path, $.model.opened ?? undefined))
				}
				const next = $.evolve({
					path,
					opened: editing,
					editing: null,
					leaving: null,
					menu: null,
					...(elsewhere ? { search: '', sort: initialFileSortState, selected: [] } : {}),
				})
				return editing === null
					? next
					: next.run(ReadTextFile.make({ where, instanceId, path: editing }))
			},
			ToggledMenu: ($, { id, open }) =>
				open ? $.evolve({ menu: id }) : $.model.menu === id ? $.evolve({ menu: null }) : $.model,
			StuckHeader: ($, { stuck }) => $.evolve({ stuck }),
			TriedToLeave: ($, { attempt }) => $.evolve({ leaving: { attempt, saving: false } }),
			CanceledLeave: ($) => $.evolve({ leaving: null }),
			DiscardedChanges: ($) => {
				const { leaving, editing } = $.model
				if (leaving === null || editing === null) return $.model
				return $.evolve({ leaving: null, editing: { ...editing, text: editing.original } }).run(
					Router.Retry.make({ attempt: leaving.attempt }).pipe(Command.asNoop),
				)
			},
			SavedBeforeLeaving: ($) => {
				const { leaving, editing } = $.model
				if (leaving === null || editing === null) return $.model
				return $.evolve({ leaving: { ...leaving, saving: true } }).run(write($.props, editing))
			},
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
			ClosedDialog: ($) => $.evolve({ dialog: { _tag: 'None' }, checking: null }),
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
						? $.run(open($.props, item.path))
						: opensAsText(item.name)
							? $.run(open($.props, $.model.path, item.path))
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
				$.evolve({ checking: { path: item.path, slow: false } }).run(
					CheckExtract.make({ where: $.props.where, instanceId: $.props.instanceId, item }),
				),
			CheckingTookLong: ($) =>
				$.evolve({ checking: $.model.checking && { ...$.model.checking, slow: true } }),
			CheckExtractFailed: ($, { path, reason }) =>
				$.evolve({ checking: $.model.checking?.path === path ? null : $.model.checking }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
			CheckedExtract: ($, { item, conflicts }) =>
				$.model.checking?.path !== item.path
					? $.model
					: conflicts.length === 0
						? $.evolve({ checking: null }).run(extract($.props, item))
						: $.evolve({
								checking: null,
								dialog: { _tag: 'Conflicts', item, files: conflicts },
							}),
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
			// Another file may have been opened while this one was read.
			Read: ($, { path, text }) =>
				$.model.opened === path ? $.evolve({ editing: { path, text, original: text } }) : $.model,
			Edited: ($, { text }) =>
				$.evolve({ editing: (editing) => (editing === null ? null : { ...editing, text }) }),
			ClickedReset: ($) =>
				$.evolve({
					editing: (editing) => (editing === null ? null : { ...editing, text: editing.original }),
				}),
			ClickedSave: ($) =>
				$.model.editing === null ? $.model : $.run(write($.props, $.model.editing)),
			Saved: ($, { path, text }) => {
				const { leaving, editing } = $.model
				const saved = $.evolve({
					leaving: leaving?.saving === true ? null : leaving,
					editing: editing?.path === path ? { ...editing, original: text } : editing,
				}).send(
					Notifications,
					NotificationChange.Added({
						notification: { title: $.reads.intl.formatMessage(messages.saved), type: 'success' },
					}),
				)
				return leaving?.saving === true
					? saved.run(Router.Retry.make({ attempt: leaving.attempt }).pipe(Command.asNoop))
					: saved
			},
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
			Failed: ($, { title, reason }) => {
				const told = $.evolve({ leaving: null }).send(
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
				)
				// A file that can't be read leaves nothing to show but its folder.
				return title === 'open' && $.model.editing === null
					? told.run(Router.replace(AppRoute, routeTo($.props, $.model.path)).pipe(Command.asNoop))
					: told
			},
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
		subscriptions: ({ props, model }) => [
			Router.subscription(
				AppRoute,
				routeTo(props, model.path, model.opened ?? undefined),
				(route, { index }) =>
					(route._tag === 'InstanceFiles' || route._tag === 'ServerManageFiles') &&
					route.params.id === props.instanceId
						? Message.Arrived({
								path: route.search.path ?? '',
								editing: route.search.editing ?? null,
								index,
							})
						: Message.Ignored(),
			),
			isUnsaved(model.editing) &&
				Router.blocked('files', (attempt) => Message.TriedToLeave({ attempt })),
			model.checking !== null &&
				Subscription.make('checking', model.checking.path, () =>
					Stream.fromEffect(Effect.sleep('1 second')).pipe(
						Stream.map(() => Message.CheckingTookLong()),
					),
				),
		],
		view: (h, model) => {
			const intl = h.reads.intl
			const items = AsyncResult.isSuccess(h.queries.files) ? h.queries.files.value : []
			const shown = sortFileItems(
				items.filter((item) => item.name.toLowerCase().includes(model.search.toLowerCase())),
				model.sort,
			)
			const refused = isContentFolder(h.props.where, model.path)
				? intl.formatMessage(messages.managedContent)
				: undefined
			const { opened } = model
			// The listing says whether the file can change, so nothing is typed before it is there.
			const openedReadOnly =
				refused !== undefined ||
				!AsyncResult.isSuccess(h.queries.files) ||
				items.some((item) => item.path === opened && item.readOnly)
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
						FileToolbar(h, {
							intl,
							root: AsyncResult.isSuccess(h.queries.root) ? h.queries.root.value : null,
							path: model.path,
							editing: opened === null ? undefined : nameOf(opened),
							search: {
								value: model.search,
								onInput: (search) => Message.Searched({ search }),
							},
							refresh:
								h.props.showRefreshButton === true
									? { running: model.refreshing, onClick: Message.ClickedRefresh() }
									: undefined,
							add: {
								refused,
								menuOpen: model.menu === ADD_MENU,
								onMenu: (open) => Message.ToggledMenu({ id: ADD_MENU, open }),
								onUpload: (files) => Message.ChoseFiles({ files }),
								onCreate: (kind) => Message.OpenedDialog({ dialog: { _tag: 'Create', kind } }),
							},
							onOpen: (path) => Message.Opened({ path }),
						}),
						opened !== null
							? Editor(h, intl, opened, model.editing, openedReadOnly)
							: FileDrop(h, {
									key: 'drop',
									props: { multiple: true, disabled: refused !== undefined },
									onEmit: {
										Picked: ({ files }) => Message.ChoseFiles({ files }),
										Rejected: () => undefined,
									},
									view: (drop) =>
										drop
											.root(
												h.div.class(
													'@container relative flex flex-col overflow-clip rounded-[20px] border border-solid border-surface-4 shadow-sm data-[drag-over]:border-brand',
													model.stuck && 'border-t-0',
												),
											)
											.children(
												h.div
													.class(
														'sticky top-0 z-10 flex h-12 w-full select-none items-center justify-between gap-4 bg-surface-3 px-3 transition-[border-radius] duration-100',
														model.stuck
															? 'rounded-none border-0 border-y border-solid border-surface-4 shadow-md before:pointer-events-none before:absolute before:inset-x-0 before:-top-4 before:h-5 before:bg-surface-3'
															: 'rounded-t-[20px]',
													)
													.onMount(
														StickyObserverMount({ label: 'FileList' }).pipe(
															Mount.map((stuck) => Message.StuckHeader({ stuck })),
														),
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
														h.div.class(BODY).children(ListFailed(h, intl, h.props.where, cause)),
													// A search that finds nothing leaves only the header, as in Modrinth's.
													onSuccess: () =>
														items.length === 0
															? h.div.class(BODY).children(
																	EmptyState(h, {
																		type: 'empty-inbox',
																		heading: intl.formatMessage(messages.emptyTitle),
																		description: intl.formatMessage(messages.emptyDescription),
																		hidePattern: true,
																	}),
																)
															: h.div.class('flex flex-col').children(
																	shown.map((item, index) =>
																		Row(h, intl, item, {
																			selected: model.selected.includes(item.path),
																			index,
																			last: index === shown.length - 1,
																			local: h.props.where._tag === 'Local',
																			folderReadOnly: refused !== undefined,
																			drag: model.drag,
																			menuOpen: model.menu === item.path,
																		}),
																	),
																),
												}),
											),
								}),
					),
				}),
				opened === null && selected.length > 0 && SelectionBar(h, intl, selected, refused),
				isUnsaved(model.editing) && UnsavedBar(h, intl, openedReadOnly),
				UnsavedModal(h, intl, model.leaving?.saving === false),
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
				Conflicts(
					h,
					intl,
					h.props.where,
					dialog._tag === 'Conflicts' ? dialog.files : null,
					model.checking?.slow === true,
				),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				InstanceFiles.layer,
				RootFolder.layer,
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

/** A folder that failed to list, with the way back and another try. */
const ListFailed = (
	h: H,
	intl: VIntl,
	where: Where,
	cause: Cause.Cause<{ readonly _tag: string }>,
) => {
	const title = intl.formatMessage(messages.errorTitle)
	const error = Option.getOrUndefined(Cause.findErrorOption(cause))
	if (error?._tag === 'InstanceNotFound') return LoadFailed(h, intl, where, title, cause)
	return EmptyState(h, {
		type: 'error',
		heading: title,
		description:
			error?._tag === 'FileNotFound'
				? intl.formatMessage(messages.errorMessage)
				: causeMessage(cause),
		hidePattern: true,
		actions: [
			Button(h, { type: 'outlined', size: 'lg' })
				.on('click', Message.Opened({ path: '' }))
				.children(HomeIcon(h), intl.formatMessage(messages.goToHome)),
			Button(h, { type: 'colored', color: 'brand', size: 'lg' })
				.on('click', Message.ClickedRefresh())
				.children(RefreshCwIcon(h), intl.formatMessage(messages.tryAgain)),
		],
	})
}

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

const Row = (
	h: H,
	intl: VIntl,
	item: InstanceFileItem,
	{
		selected,
		index,
		last,
		local,
		folderReadOnly,
		drag,
		menuOpen,
	}: {
		readonly selected: boolean
		readonly index: number
		readonly last: boolean
		readonly local: boolean
		readonly folderReadOnly: boolean
		readonly drag: Drag | null
		readonly menuOpen: boolean
	},
) => {
	const t = intl.formatMessage
	const dragging = drag?.started === true
	const isSource = dragging && drag.item.path === item.path
	const isDropTarget = dragging && item.type === 'directory' && drag.target === item.path
	const formatBytes = useFormatBytes(intl)
	const zip = item.name.toLowerCase().endsWith('.zip')
	const folder = item.type === 'directory'
	const opens = folder || opensAsText(item.name)
	const readOnly = folderReadOnly || item.readOnly
	const change = readOnly ? { disabled: true, tooltip: t(messages.managedContent) } : {}
	const options = [
		{
			id: 'copy-filename',
			label: t(commonMessages.copyFilenameButton),
			icon: ClipboardCopyIcon,
			onPick: Message.ClickedCopy({ path: item.path, use: 'name' }),
		},
		{
			id: 'copy-full-path',
			label: t(commonMessages.copyFullPathButton),
			icon: ClipboardCopyIcon,
			onPick: Message.ClickedCopy({ path: item.path, use: 'path' }),
		},
		local && {
			id: 'open-in-folder',
			label: t(commonMessages.openInFolderButton),
			icon: FolderIcon,
			onPick: Message.ClickedOpenFolder({ path: item.path }),
		},
		zip && {
			id: 'extract',
			label: t(commonMessages.extractButton),
			icon: PackageOpenIcon,
			divided: true,
			...change,
			onPick: Message.ClickedExtract({ item }),
		},
		folder && {
			id: 'zip',
			label: t(messages.createZip),
			icon: FolderArchiveIcon,
			divided: true,
			...change,
			onPick: Message.ClickedZip({ item }),
		},
		{
			id: 'rename',
			label: t(commonMessages.renameButton),
			icon: EditIcon,
			divided: true,
			...change,
			onPick: Message.OpenedDialog({ dialog: { _tag: 'Rename', item } }),
		},
		{
			id: 'move',
			label: t(commonMessages.moveButton),
			icon: RightArrowIcon,
			...change,
			onPick: Message.OpenedDialog({ dialog: { _tag: 'Move', item } }),
		},
		item.type === 'file' && {
			id: 'download',
			label: t(commonMessages.downloadButton),
			icon: DownloadIcon,
			onPick: Message.ClickedDownload({ item }),
		},
		{
			id: 'delete',
			label: t(commonMessages.deleteLabel),
			icon: TrashIcon,
			danger: true,
			...change,
			onPick: Message.OpenedDialog({ dialog: { _tag: 'Delete', items: [item] } }),
		},
	].filter((option) => option !== false)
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
	const row = h.div
		.attr('role', 'button')
		.attr('tabindex', '0')
		.attr('data-file-path', item.path)
		.attr('data-file-type', item.type)
		.class(
			'group m-0 flex w-full select-none items-center justify-between gap-4 overflow-hidden border-0 border-t border-solid border-surface-4 px-3 py-3 transition-colors duration-100 focus:!outline-none',
			isDropTarget
				? '!bg-brand-highlight'
				: selected
					? 'bg-surface-2.5'
					: index % 2 === 0
						? 'bg-surface-2'
						: 'bg-surface-1.5',
			last && 'rounded-b-[20px]',
			isSource && 'opacity-50',
			opens && 'cursor-pointer hover:bg-surface-2.5',
		)
		.on('keydown', ({ key }) => (key === 'Enter' ? Message.ClickedItem({ item }) : undefined))
		.on('click', Message.ClickedItem({ item }))
		.on(
			'pointerdown',
			({ button, x, y }) =>
				button === 0 && !readOnly ? Message.PressedRow({ item, x, y }) : undefined,
			{ capturePointer: true },
		)
		.on('pointermove', ({ x, y }) =>
			drag === null ? undefined : Message.MovedPointer({ x, y, target: folderAt(x, y) }),
		)
		.on('pointerup', () => (drag === null ? undefined : Message.ReleasedPointer()))
		.on('pointercancel', () => (drag === null ? undefined : Message.CanceledPointer()))
	return ActionMenu(h, {
		key: item.path,
		label: t(commonMessages.actionsLabel),
		open: menuOpen,
		onOpenChange: (open) => Message.ToggledMenu({ id: item.path, open }),
		options,
		view: (menu) =>
			menu.context(row).children(
				h.div.class(NAME_CELL, 'pointer-events-none').children(
					guard('pointer-events-auto flex shrink-0').children(
						Checkbox(h, {
							key: `select:${item.path}`,
							value: selected,
							description: t(messages.selectItem, { name: item.name }),
							onInput: (selected) => Message.SelectedRow({ path: item.path, selected }),
						}),
					),
					h.div
						.class('flex min-w-0 items-center gap-3')
						.children(
							icon(h).class(
								'size-5 shrink-0 group-hover:text-contrast group-focus-visible:text-contrast',
							),
							h.span
								.class('truncate group-hover:text-contrast group-focus-visible:text-contrast')
								.children(item.name),
						),
				),
				h.span
					.class(SIZE_CELL, 'text-nowrap text-sm text-secondary')
					.children(
						folder
							? t(messages.itemCount, { count: item.count ?? 0 })
							: item.size === null
								? ''
								: formatBytes(item.size),
					),
				h.span
					.class(CREATED_CELL, 'text-nowrap text-sm text-secondary')
					.children(formatDate(item.created)),
				h.span
					.class(MODIFIED_CELL, 'text-nowrap text-sm text-secondary')
					.children(formatDate(item.modified)),
				guard('grid min-w-[51px] shrink-0 items-center justify-items-end @[900px]:ml-8').children(
					h.span
						.attr('aria-hidden', 'true')
						.class('invisible col-start-1 row-start-1 text-nowrap font-semibold')
						.children(t(commonMessages.actionsLabel)),
					menu
						.button(
							IconButton(h, { type: 'quiet', label: t(commonMessages.actionsLabel) }).class(
								'col-start-1 row-start-1',
							),
						)
						.children(MoreHorizontalIcon(h).attr('aria-hidden', 'true')),
				),
			),
	})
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

/** A text file open for editing in place of the folder. Until it is read, the box stays empty. */
const Editor = (
	h: H,
	intl: VIntl,
	path: string,
	editing: typeof Editing.Type | null,
	readOnly: boolean,
) =>
	h.div.class('flex flex-col gap-2').children(
		readOnly && h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.readOnlyFile)),
		h.textarea
			.attr('spellcheck', 'false')
			.attr('aria-label', nameOf(path))
			.prop('readOnly', readOnly || editing === null)
			.class(
				'h-[60vh] w-full resize-none rounded-[20px] border border-solid border-surface-4 bg-surface-2 p-4 font-mono text-sm text-contrast',
			)
			.prop('value', editing?.text ?? '')
			.on('input', ({ value }) => Message.Edited({ text: value })),
	)

/** The bar over an edited file, in the look of `FloatingActionBar`, which counts a selection. */
const UnsavedBar = (h: H, intl: VIntl, readOnly: boolean) =>
	h.div
		.key('unsaved')
		.attr('aria-live', 'polite')
		.class(
			'floating-action-bar pointer-events-none fixed bottom-0 left-[var(--left-bar-width,0px)] right-[var(--right-bar-width,0px)] z-20 p-4 drop-shadow-2xl',
		)
		.children(
			h.div
				.class(
					'pointer-events-auto mx-auto flex w-fit min-w-[min(560px,100%)] max-w-full items-center gap-1.5 rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 md:max-w-[75%]',
				)
				.children(
					h.p
						.class('m-0 px-1 text-sm font-semibold md:text-base')
						.children(intl.formatMessage(messages.unsaved)),
					h.div
						.class('ml-auto flex gap-2')
						.children(
							Button(h, { type: 'quiet' })
								.on('click', Message.ClickedReset())
								.children(HistoryIcon(h), intl.formatMessage(commonMessages.resetButton)),
							Button(h, { type: 'colored', color: 'brand', disabled: readOnly })
								.on('click', Message.ClickedSave())
								.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
						),
				),
		)

/** Asks what to do with an edited file's changes before leaving it. */
const UnsavedModal = (h: H, intl: VIntl, open: boolean) =>
	NewModal(h, {
		key: 'unsaved-modal',
		props: {
			open,
			fade: 'warning',
			header: intl.formatMessage(messages.unsavedHeader),
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.CanceledLeave(), AfterHide: () => undefined },
		slots: {
			body: h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.unsavedBody)),
			actions: h.div
				.class('flex justify-end gap-2')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', Message.CanceledLeave())
						.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', Message.DiscardedChanges())
						.children(TrashIcon(h), intl.formatMessage(messages.discard)),
					Button(h, { type: 'colored', color: 'green' })
						.on('click', Message.SavedBeforeLeaving())
						.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
				),
		},
	})

/** What can be done to the selected items. */
const SelectionBar = (
	h: H,
	intl: VIntl,
	selected: ReadonlyArray<InstanceFileItem>,
	refused: string | undefined,
) =>
	FloatingActionBar(h, {
		intl,
		label: intl.formatMessage(commonMessages.selectionActionsLabel),
		count: selected.length,
		onClear: Message.ClearedSelection(),
		actions: [
			FloatingActionBarButton(h, {
				label: intl.formatMessage(messages.createZip),
				icon: FolderArchiveIcon,
				disabled: refused !== undefined,
			}).on('click', Message.OpenedDialog({ dialog: { _tag: 'Zip' } })),
			FloatingActionBarDivider(h),
			FloatingActionBarButton(h, {
				label: intl.formatMessage(commonMessages.deleteLabel),
				icon: TrashIcon,
				color: 'red',
				interaction: 'filled',
				disabled: refused !== undefined || selected.some((item) => item.readOnly),
			}).on('click', Message.OpenedDialog({ dialog: { _tag: 'Delete', items: selected } })),
		],
	})

/** The files extracting a zip would replace, for the user to agree to before it does. */
const Conflicts = (
	h: H,
	intl: VIntl,
	where: Where,
	files: ReadonlyArray<string> | null,
	checking: boolean,
) =>
	NewModal(h, {
		key: 'conflicts',
		props: {
			open: files !== null || checking,
			header: intl.formatMessage(messages.conflictHeader),
			maxWidth: '500px',
			width: '500px',
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-4').children(
				checking &&
					h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.checkingConflicts)),
				!checking &&
					Admonition(h, {
						type: 'warning',
						header: intl.formatMessage(messages.conflictWarningHeader),
						body: intl.formatMessage(
							where._tag === 'Core' ? messages.conflictWarningServer : messages.conflictWarning,
							{ count: files?.length ?? 0 },
						),
					}),
				!checking &&
					h.div
						.class('flex items-center gap-1')
						.children(
							MinusIcon(h).attr('aria-hidden', 'true'),
							intl.formatMessage(messages.overwrittenCount, { count: files?.length ?? 0 }),
						),
				!checking &&
					h.ul
						.class(
							'm-0 flex max-h-[272px] flex-col overflow-y-auto rounded-xl border border-solid border-surface-5 bg-surface-2 px-4 py-2',
						)
						.children(
							(files ?? []).map((file) =>
								h.li
									.key(file)
									.class('flex h-10 list-none items-center gap-2 text-sm font-medium text-contrast')
									.children(
										MinusIcon(h).class('shrink-0 text-red').attr('aria-hidden', 'true'),
										h.span.class('min-w-0 truncate').attr('title', file).children(file),
									),
							),
						),
				h.div
					.class('flex justify-end gap-2')
					.children(
						Button(h, { type: 'outlined' })
							.on('click', Message.ClosedDialog())
							.children(
								XIcon(h).attr('aria-hidden', 'true'),
								intl.formatMessage(commonMessages.cancelButton),
							),
						Button(h, { type: 'colored', color: 'brand', disabled: checking })
							.on('click', Message.ConfirmedOverwrite())
							.children(
								CheckIcon(h).attr('aria-hidden', 'true'),
								intl.formatMessage(messages.overwrite),
							),
					),
			),
		},
	})
