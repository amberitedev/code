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
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { AceEditorEvent } from '@amberite/ui/composables/ace-editor'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages, type MessageDescriptor, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { getFileExtensionIcon } from '@amberite/ui/utils/auto-icons'
import {
	canOpenInFileEditor,
	getFileExtension,
	isImageFile,
} from '@amberite/ui/utils/file-extensions'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import BracesIcon from '@modrinth/assets/icons/braces.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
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
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Query, Router, Subscription, UiSchema } from 'effect/ui'
import { HttpClient } from 'effect/http'
import { Html, HtmlSubscription } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'
import * as FileSystem from 'effect/FileSystem'
import { Dialog as SystemDialog, Opener } from '@rsfx/platform-tauri'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { tryEach } from '../content/tryEach.ts'
import { upload } from '../content/upload.ts'
import { AppRoute } from '../routes.ts'
import { createPaste } from '../troubleshooting/paste.ts'
import { FileEditor, FileSearch, FileSearchAction, searchFile } from './FileEditor.ts'
import { FileImage } from './FileImage.ts'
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
	currentLocation: {
		id: 'files.move-modal.current-location',
		defaultMessage: 'Current location',
	},
	destinationPath: { id: 'files.move-modal.destination-path', defaultMessage: 'Destination path' },
	destinationPlaceholder: {
		id: 'files.move-modal.destination-placeholder',
		defaultMessage: 'e.g. /my-folder',
	},
	newName: { id: 'files.rename-modal.new-name-label', defaultMessage: 'New name' },
	nameLabel: { id: 'files.validation.name-label', defaultMessage: 'Name' },
	nameRequired: { id: 'files.validation.name-required', defaultMessage: 'Name is required.' },
	nameInvalidFile: {
		id: 'files.validation.name-invalid-file',
		defaultMessage:
			'Name must contain only alphanumeric characters, dashes, underscores, dots, or spaces.',
	},
	nameInvalidDirectory: {
		id: 'files.validation.name-invalid-directory',
		defaultMessage:
			'Name must contain only alphanumeric characters, dashes, underscores, or spaces.',
	},
	deleteFileHeader: { id: 'files.delete-modal.header', defaultMessage: 'Delete file' },
	deleteHeader: { id: 'files.delete-modal.deleting-name', defaultMessage: 'Deleting "{name}"' },
	deleteFile: {
		id: 'files.delete-modal.warning.file',
		defaultMessage: 'This file will be permanently deleted. This action cannot be undone.',
	},
	deleteFolder: {
		id: 'files.delete-modal.warning.folder',
		defaultMessage:
			'This folder and all its contents will be permanently deleted. This action cannot be undone.',
	},
	dropToUpload: {
		id: 'files.upload.drag-and-drop.drop-to-upload',
		defaultMessage: 'Drop {type} here to upload',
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
	savedText: {
		id: 'files.editor.file-saved-text',
		defaultMessage: 'Your file has been saved.',
	},
	saveFailed: { id: 'files.editor.save-failed-title', defaultMessage: 'Save failed' },
	saveFailedText: {
		id: 'files.editor.save-failed-text',
		defaultMessage: 'Could not save the file.',
	},
	openFailed: { id: 'files.editor.failed-to-open-title', defaultMessage: 'Failed to open file' },
	openFailedText: {
		id: 'files.editor.failed-to-open-text',
		defaultMessage: 'Could not load file contents.',
	},
	copyFailed: { id: 'files.row.copy-failed', defaultMessage: 'Copy failed' },
	logShared: { id: 'files.editor.log-url-copied-title', defaultMessage: 'Log URL copied' },
	logSharedText: {
		id: 'files.editor.log-url-copied-text',
		defaultMessage: 'Your log file URL has been copied to your clipboard.',
	},
	shareFailed: {
		id: 'files.editor.failed-to-share-title',
		defaultMessage: 'Failed to share file',
	},
	shareFailedText: {
		id: 'files.editor.failed-to-share-text',
		defaultMessage: 'Could not upload to mclo.gs.',
	},
	undone: {
		id: 'files.undo.undone',
		defaultMessage: '{kind, select, move {Move} other {Rename}} undone',
	},
	undoneText: {
		id: 'files.undo.undone-text',
		defaultMessage:
			'{name} has been restored to its original {kind, select, move {location} other {name}}',
	},
	redone: {
		id: 'files.undo.redone',
		defaultMessage: '{kind, select, move {Move} other {Rename}} redone',
	},
	redoneText: {
		id: 'files.undo.redone-text',
		defaultMessage: '{name} has been {kind, select, move {moved} other {renamed}} again',
	},
	revertFailed: {
		id: 'files.undo.failed',
		defaultMessage: '{by, select, undo {Undo} other {Redo}} failed',
	},
	revertFailedText: {
		id: 'files.undo.failed-text',
		defaultMessage: 'Failed to {by} the last {kind} operation',
	},
	deleted: { id: 'servers.files.deleted', defaultMessage: 'File deleted' },
	deletedText: {
		id: 'servers.files.deleted-text',
		defaultMessage: 'Your file has been deleted.',
	},
	renamed: { id: 'servers.files.renamed', defaultMessage: 'Renamed' },
	renamedText: { id: 'servers.files.renamed-text', defaultMessage: 'Renamed to {name}' },
	moved: { id: 'servers.files.moved', defaultMessage: 'Moved' },
	movedText: { id: 'servers.files.moved-text', defaultMessage: 'Moved to {destination}' },
	fileCreated: { id: 'servers.files.file-created', defaultMessage: 'File created' },
	folderCreated: { id: 'servers.files.folder-created', defaultMessage: 'Folder created' },
	createdText: { id: 'servers.files.created', defaultMessage: 'Created {name}' },
	zipCreated: { id: 'servers.files.zip-created', defaultMessage: 'ZIP created' },
	extractionStarted: {
		id: 'files.layout.extraction-started-title',
		defaultMessage: 'Extraction started',
	},
	unsaved: { id: 'files.layout.unsaved-changes', defaultMessage: 'You have unsaved changes.' },
	file: { id: 'files.type.file', defaultMessage: 'file' },
	folder: { id: 'files.type.folder', defaultMessage: 'folder' },
	selectItem: { id: 'files.row.select', defaultMessage: 'Select {name}' },
	saveAs: { id: 'instance.files.save-as', defaultMessage: 'Save as...' },
	createZip: { id: 'files.layout.create-zip', defaultMessage: 'Create ZIP' },
	zipName: { id: 'files.create-zip-modal.name-label', defaultMessage: 'Archive name' },
	zipNameRequired: {
		id: 'files.create-zip-modal.required',
		defaultMessage: 'Enter an archive name.',
	},
	zipNameTaken: {
		id: 'files.create-zip-modal.already-exists',
		defaultMessage: 'A file with this name already exists.',
	},
	zipNameInvalid: {
		id: 'files.create-zip-modal.invalid',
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
	uploadConflictHeader: {
		id: 'files.conflict-modal.upload-header',
		defaultMessage: 'Upload summary',
	},
	uploadConflictWarning: {
		id: 'files.conflict-modal.upload-overwrite-warning',
		defaultMessage:
			'{count, plural, one {This file already exists} other {These {count} files already exist}}, and will be overwritten if you proceed with the upload.',
	},
	conflictWarningMany: {
		id: 'files.conflict-modal.overwrite-many-warning',
		defaultMessage:
			'Over 100 files will be overwritten if you proceed with extraction; here are some of them.',
	},
	overwriteFile: {
		id: 'files.overwrite-file',
		defaultMessage: 'Will overwrite {path}',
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
})

/** A change to an instance's files. */
const FileAction = Schema.TaggedUnion({
	CreateFile: { path: Schema.String },
	CreateFolder: { path: Schema.String },
	Move: {
		source: Schema.String,
		destination: Schema.String,
		/** The move takes back the last one, or makes it again. */
		by: Schema.optional(Schema.Literals(['undo', 'redo'])),
	},
	Extract: { path: Schema.String },
	Zip: { request: InstanceZipRequest },
	Write: { path: Schema.String, text: Schema.String },
	Upload: { folder: Schema.String, files: Schema.Array(Schema.instanceOf(File)) },
	/** Lists the folders again, changing nothing. */
	Refresh: {},
})
type FileAction = typeof FileAction.Type

/** A move as it was made, for taking it back. A rename moves a file within its folder. */
const Moved = Schema.Struct({ source: Schema.String, destination: Schema.String })
type Moved = typeof Moved.Type

const failureTitles = {
	CreateFile: commonMessages.createFailedLabel,
	CreateFolder: commonMessages.createFailedLabel,
	Rename: commonMessages.renameFailedLabel,
	Move: commonMessages.moveFailedLabel,
	Delete: commonMessages.deleteFailedLabel,
	Extract: commonMessages.extractFailedLabel,
	Zip: commonMessages.zipFailedLabel,
	Write: messages.saveFailed,
	Upload: commonMessages.uploadFailedLabel,
	Refresh: messages.errorTitle,
	Download: commonMessages.downloadFailedLabel,
	Read: messages.openFailed,
	Reveal: messages.openFailed,
	Copy: messages.copyFailed,
	Share: messages.shareFailed,
}
/** Said in place of the reason. */
const failureTexts: Partial<Record<Failure, MessageDescriptor>> = {
	Write: messages.saveFailedText,
	Read: messages.openFailedText,
	Share: messages.shareFailedText,
}
type Failure = keyof typeof failureTitles

/** Files picked or dropped, on their way to `folder`. */
const Uploading = Schema.Struct({
	folder: Schema.String,
	uploads: Schema.Array(Schema.instanceOf(File)),
})

const Dialog = Schema.TaggedUnion({
	None: {},
	Create: { kind: Schema.Literals(['file', 'directory']) },
	Rename: { item: InstanceFileItem },
	Move: { item: InstanceFileItem },
	Delete: { items: Schema.Array(InstanceFileItem) },
	Zip: {},
	/** A zip whose extraction would replace `files`, waiting for the user to agree. */
	Conflicts: { item: InstanceFileItem, files: Schema.Array(Schema.String) },
	/** The same for files to upload. */
	UploadConflicts: { ...Uploading.fields, files: Schema.Array(Schema.String) },
})
type Dialog = typeof Dialog.Type

/** The open file as edited here. */
const Editing = Schema.Struct({
	path: Schema.String,
	text: Schema.String,
	/** What the file held when it was last read or saved. */
	original: Schema.String,
	/** The file isn't UTF-8, so saving this text would change more than was typed. */
	lossy: Schema.Boolean,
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
	PressedUndo: {},
	PressedRedo: {},
	Moved: { ...Moved.fields, by: Schema.optional(Schema.Literals(['undo', 'redo'])) },
	ConfirmedDelete: {},
	ConfirmedOverwrite: {},
	ClickedItem: { item: InstanceFileItem },
	PressedRow: { item: InstanceFileItem, x: Schema.Number, y: Schema.Number },
	RightClickedRow: { path: Schema.String },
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
	Read: { path: Schema.String, text: Schema.String, lossy: Schema.Boolean },
	ReadImage: { path: Schema.String, image: Schema.instanceOf(Blob) },
	Searching: { action: FileSearchAction },
	ClickedShare: {},
	SharedLog: {},
	Saved: { path: Schema.String, text: Schema.String },
	Edited: { text: Schema.String },
	ClickedSave: {},
	ClickedReset: {},
	ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	CheckedUpload: { ...Uploading.fields, conflicts: Schema.Array(Schema.String) },
	/** `left` is what a bulk delete could not take, picked again for another try. */
	FailedDelete: { left: Schema.Array(Schema.String), reason: Schema.String },
	Deleted: {},
	Done: { action: FileAction },
	RevertFailed: {
		by: Schema.Literals(['undo', 'redo']),
		kind: Schema.Literals(['move', 'rename']),
	},
	Copied: { title: Schema.String },
	SettledRefresh: {},
	Failed: {
		failure: Schema.Literals(Object.keys(failureTitles) as ReadonlyArray<Failure>),
		reason: Schema.String,
	},
	ClickedRefresh: {},
	ClickedOpenFolder: { path: Schema.String },
	ClickedCopy: { path: Schema.String, use: Schema.Literals(['name', 'path']) },
	Ignored: {},
})

const FileListEvents = UiSchema.TaggedEnum({
	/** The user saved a file here. */
	Wrote: { path: Schema.String },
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

/** The files of the open folder its search leaves. */
const searched = (items: ReadonlyArray<InstanceFileItem>, search: string) =>
	items.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()))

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

const zipFile = (name: string) => (name.toLowerCase().endsWith('.zip') ? name : `${name}.zip`)

/** What is wrong with the name typed in `dialog`, beside the open folder's `items`. */
const nameProblem = (dialog: Dialog, name: string, items: ReadonlyArray<InstanceFileItem>) => {
	if (dialog._tag === 'Zip')
		return name === ''
			? messages.zipNameRequired
			: name === '.' || name === '..' || /[\\/]/.test(name)
				? messages.zipNameInvalid
				: items.some((item) => item.name === zipFile(name))
					? messages.zipNameTaken
					: undefined
	if (dialog._tag !== 'Create' && dialog._tag !== 'Rename') return undefined
	if (name === '') return messages.nameRequired
	const folder = (dialog._tag === 'Create' ? dialog.kind : dialog.item.type) === 'directory'
	return (folder ? /^[a-zA-Z0-9-_\s]+$/ : /^[a-zA-Z0-9-_.\s]+$/).test(name)
		? undefined
		: folder
			? messages.nameInvalidDirectory
			: messages.nameInvalidFile
}

/** A file mclo.gs reads, so its text can be shared there. */
const isLog = (path: string) => /^(logs|crash-reports)/.test(path) || path.endsWith('.log')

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
			return yield* engine.MoveInstanceFile({
				instanceId,
				source: action.source,
				destination: action.destination,
			})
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

const isRename = ({ source, destination }: Moved) => parentOf(source) === parentOf(destination)

/** Turns the Refresh button back on a second after a click. */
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
						Effect.succeed(
							Message.Failed({
								failure: use === 'open' ? 'Reveal' : 'Copy',
								reason: error.message,
							}),
						),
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
									: action._tag === 'Move'
										? Message.Moved({
												source: action.source,
												destination: action.destination,
												by: action.by,
											})
										: Message.Done({ action }),
							onFailure: (error) => {
								if (action._tag !== 'Move')
									return Message.Failed({ failure: action._tag, reason: error.message })
								const rename = isRename(action)
								return action.by === undefined
									? Message.Failed({
											failure: rename ? 'Rename' : 'Move',
											reason: error.message,
										})
									: Message.RevertFailed({ by: action.by, kind: rename ? 'rename' : 'move' })
							},
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Deletes files and folders, all it can, then lists the folders again. One already gone counts. */
export class DeleteFiles extends Command.Service<DeleteFiles>()('files/DeleteFiles', {
	args: { ...At, items: Schema.Array(InstanceFileItem) },
	success: Message,
	invalidates: () => [InstanceFilesTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, items }) =>
					onEngine(where, (engine) =>
						tryEach(items, ({ path, type }) =>
							engine
								.DeleteInstanceFile({ instanceId, path, recursive: type === 'directory' })
								.pipe(Effect.catchTags({ FileNotFound: () => Effect.void })),
						),
					).pipe(
						Effect.map(([first, ...others]) =>
							first === undefined
								? Message.Deleted()
								: Message.FailedDelete({
										left: items.length > 1 ? [first, ...others].map(({ item }) => item.path) : [],
										reason: causeMessage(first.cause),
									}),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/** Which files an upload would replace, read anew since nothing watches a folder. */
export class CheckUpload extends Command.Service<CheckUpload>()('files/CheckUpload', {
	args: { ...At, ...Uploading.fields },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, folder, uploads }) =>
					onEngine(where, (engine) => engine.ListInstanceFiles({ instanceId, path: folder })).pipe(
						Effect.match({
							onSuccess: (items) => {
								// Windows tells no upper from lower case in a name.
								const names = new Set(uploads.map(({ name }) => name.toLowerCase()))
								return Message.CheckedUpload({
									folder,
									uploads,
									conflicts: items
										.filter(
											({ name, type }) => type !== 'directory' && names.has(name.toLowerCase()),
										)
										.map(({ path }) => path),
								})
							},
							onFailure: (error) => Message.Failed({ failure: 'Upload', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Says a change worked. The source says so for a server only; an instance's list just changes. */
const succeeded = (title: string, text?: string) =>
	NotificationChange.Added({
		notification: { title, ...(text === undefined ? {} : { text }), type: 'success' },
	})

const isUnsaved = (editing: typeof Editing.Type | null) =>
	editing !== null && editing.text !== editing.original

const write = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	{ path, text }: typeof Editing.Type,
) => ChangeFiles.make({ where, instanceId, action: { _tag: 'Write', path, text } })

const uploadTo = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	{ folder, uploads }: typeof Uploading.Type,
) => ChangeFiles.make({ where, instanceId, action: { _tag: 'Upload', folder, files: uploads } })

const extractionStarted = (intl: VIntl) =>
	NotificationChange.Added({
		notification: { title: intl.formatMessage(messages.extractionStarted), type: 'success' },
	})

const extract = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	item: InstanceFileItem,
) =>
	ChangeFiles.make({
		where,
		instanceId,
		action: { _tag: 'Extract', path: item.path },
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

/** Puts a log's text on mclo.gs and copies the link. */
class ShareFile extends Command.Service<ShareFile>()('files/ShareFile', {
	args: { text: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			HttpClient.HttpClient,
			(http) =>
				({ text }) =>
					createPaste(text).pipe(
						Effect.flatMap((url) =>
							Effect.tryPromise({
								try: () => navigator.clipboard.writeText(url),
								catch: () => 'The clipboard refused it.',
							}),
						),
						Effect.match({
							onSuccess: () => Message.SharedLog(),
							onFailure: (error) =>
								Message.Failed({
									failure: 'Share',
									reason: typeof error === 'string' ? error : error.message,
								}),
						}),
						Effect.provideService(HttpClient.HttpClient, http),
					),
		),
	)
}

/** Reads a file for the editor: an image as it is, anything else as text. */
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
						Effect.flatMap((blob) =>
							Effect.promise(async (): Promise<typeof Message.Type> => {
								if (isImageFile(getFileExtension(path)))
									return Message.ReadImage({ path, image: blob })
								const bytes = await blob.arrayBuffer()
								try {
									const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
									return Message.Read({ path, text, lossy: false })
								} catch {
									return Message.Read({ path, text: new TextDecoder().decode(bytes), lossy: true })
								}
							}),
						),
						Effect.catch((error) =>
							Effect.succeed(Message.Failed({ failure: 'Read', reason: error.message })),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Saves a file where the user picks with the system's save dialog, or for a Core's file through the
 * page's own download.
 */
class DownloadFile extends Command.Service<DownloadFile>()('files/DownloadFile', {
	args: { ...At, path: Schema.String, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const context = yield* engines
			const dialog = yield* SystemDialog.Dialog
			const fs = yield* FileSystem.FileSystem
			return ({ where, instanceId, path, name }) =>
				Effect.gen(function* () {
					if (where._tag === 'Local') {
						const destination = yield* dialog.save({ defaultPath: name })
						if (destination === undefined) return
						const blob = yield* onEngine(where, (engine) => readAll(engine, instanceId, path))
						const bytes = yield* Effect.promise(() => blob.arrayBuffer())
						return yield* fs.writeFile(destination, new Uint8Array(bytes))
					}
					const blob = yield* onEngine(where, (engine) => readAll(engine, instanceId, path))
					const url = URL.createObjectURL(blob)
					Object.assign(document.createElement('a'), { href: url, download: name }).click()
					URL.revokeObjectURL(url)
				}).pipe(
					Effect.match({
						onSuccess: () => Message.Ignored(),
						onFailure: (error) => Message.Failed({ failure: 'Download', reason: error.message }),
					}),
					Effect.provideContext(context),
				)
		}),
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

const formatDate = (intl: VIntl, seconds: number) =>
	formatDateTime(intl, seconds * 1000, {
		year: '2-digit',
		month: '2-digit',
		day: '2-digit',
		hour: 'numeric',
		minute: 'numeric',
	})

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
		/** Why nothing can be changed now, such as a backup being restored. */
		busy: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		path: Schema.String,
		search: Schema.String,
		sort: FileSortState,
		dialog: Dialog,
		/** The zip being checked for files its extraction would replace, until the user gives up. */
		checking: Schema.NullOr(Schema.Struct({ path: Schema.String, slow: Schema.Boolean })),
		name: Schema.String,
		/** The user tried to go on with that name, so what is wrong with it shows. */
		submitted: Schema.Boolean,
		/** The path of the open file, and what it holds once read: a text, or an image. */
		opened: Schema.NullOr(Schema.String),
		editing: Schema.NullOr(Editing),
		image: Schema.NullOr(Schema.instanceOf(Blob)),
		find: Schema.NullOr(FileSearch),
		/** The moves made here, and those taken back, both latest last. */
		moves: Schema.Array(Moved),
		undone: Schema.Array(Moved),
		leaving: Schema.NullOr(Leaving),
		/** The one open menu: a row's by its path, or the upload button's. */
		menu: Schema.NullOr(Schema.String),
		/** The row a right click is on, whose menu opens to the right of the pointer. */
		rightClicked: Schema.NullOr(Schema.String),
		stuck: Schema.Boolean,
		/** Paths of the open folder's items picked for the selection bar. */
		selected: Schema.Array(Schema.String),
		/** The Refresh button is off for a second after a click. */
		refreshing: Schema.Boolean,
		drag: Schema.NullOr(Drag),
		/** A drag just ended, so the click that follows its release is not a click on the row. */
		dragged: Schema.Boolean,
	}),
	message: Message,
	events: FileListEvents,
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
				submitted: false,
				opened: editing ?? null,
				editing: null,
				image: null,
				find: null,
				moves: [],
				undone: [],
				leaving: null,
				menu: null,
				rightClicked: null,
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
					image: null,
					find: null,
					leaving: null,
					menu: null,
					...(elsewhere ? { search: '', sort: initialFileSortState, selected: [] } : {}),
				})
				return editing === null
					? next
					: next.run(ReadTextFile.make({ where, instanceId, path: editing }))
			},
			ToggledMenu: ($, { id, open }) =>
				open
					? $.evolve({ menu: id })
					: $.model.menu === id
						? $.evolve({
								menu: null,
								rightClicked: (path) => (path === id ? null : path),
							})
						: $.model,
			RightClickedRow: ($, { path }) => $.evolve({ rightClicked: path }),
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
				if (leaving === null || editing === null || $.props.busy !== undefined) return $.model
				return $.evolve({ leaving: { ...leaving, saving: true } }).run(write($.props, editing))
			},
			Searched: ($, { search }) => $.evolve({ search }),
			Sorted: ($, { field }) => $.evolve({ sort: (sort) => handleFileSort(sort, field) }),
			OpenedDialog: ($, { dialog }) =>
				$.evolve({
					dialog,
					submitted: false,
					name:
						dialog._tag === 'Rename'
							? dialog.item.name
							: dialog._tag === 'Zip'
								? 'archive.zip'
								: '',
				}),
			ClosedDialog: ($) => $.evolve({ dialog: { _tag: 'None' }, checking: null }),
			TypedName: ($, { name }) => $.evolve({ name }),
			Submitted: ($) => {
				const { dialog, name, path, search, selected } = $.model
				const items = AsyncResult.isSuccess($.queries.files) ? $.queries.files.value : []
				if (nameProblem(dialog, name, items) !== undefined) return $.evolve({ submitted: true })
				const picked = searched(items, search).filter((item) => selected.includes(item.path))
				if (dialog._tag === 'Zip' && picked.length === 0)
					return $.evolve({ dialog: { _tag: 'None' } })
				const action: FileAction | undefined =
					dialog._tag === 'Zip'
						? {
								_tag: 'Zip',
								request: {
									target_type: 'ManyPaths',
									parent: path,
									include: picked.map((item) => item.name),
									target: join(path, zipFile(name)),
								},
							}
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
											destination: join(
												name
													.split(/[\\/]+/)
													.filter(Boolean)
													.join('/'),
												dialog.item.name,
											),
										}
									: undefined
				if (action === undefined) return $.model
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
					DeleteFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						items: dialog.items,
					}),
				)
			},
			ConfirmedOverwrite: ($) => {
				const { dialog } = $.model
				if (dialog._tag === 'UploadConflicts')
					return $.evolve({ dialog: { _tag: 'None' } }).run(uploadTo($.props, dialog))
				if (dialog._tag !== 'Conflicts') return $.model
				return $.evolve({ dialog: { _tag: 'None' } })
					.run(extract($.props, dialog.item))
					.send(Notifications, extractionStarted($.reads.intl))
			},
			PressedUndo: ($) => {
				const last = $.model.moves.at(-1)
				return last === undefined || $.props.busy !== undefined
					? $.model
					: $.evolve({ moves: $.model.moves.slice(0, -1) }).run(
							ChangeFiles.make({
								where: $.props.where,
								instanceId: $.props.instanceId,
								action: {
									_tag: 'Move',
									source: last.destination,
									destination: last.source,
									by: 'undo',
								},
							}),
						)
			},
			PressedRedo: ($) => {
				const last = $.model.undone.at(-1)
				return last === undefined || $.props.busy !== undefined
					? $.model
					: $.evolve({ undone: $.model.undone.slice(0, -1) }).run(
							ChangeFiles.make({
								where: $.props.where,
								instanceId: $.props.instanceId,
								action: { _tag: 'Move', ...last, by: 'redo' },
							}),
						)
			},
			Moved: ($, { source, destination, by }) => {
				const t = $.reads.intl.formatMessage
				if (by === undefined) {
					const next = $.evolve({
						moves: [...$.model.moves, { source, destination }],
						undone: [],
					})
					if ($.props.where._tag === 'Local') return next
					return next.send(
						Notifications,
						isRename({ source, destination })
							? succeeded(
									t(messages.renamed),
									t(messages.renamedText, { name: nameOf(destination) }),
								)
							: succeeded(
									t(messages.moved),
									t(messages.movedText, { destination: `/${destination}` }),
								),
					)
				}
				const move =
					by === 'undo' ? { source: destination, destination: source } : { source, destination }
				const kind = isRename(move) ? 'rename' : 'move'
				const name = nameOf(move.source)
				return $.evolve(
					by === 'undo'
						? { undone: [...$.model.undone, move] }
						: { moves: [...$.model.moves, move] },
				).send(
					Notifications,
					succeeded(
						t(by === 'undo' ? messages.undone : messages.redone, { kind }),
						t(by === 'undo' ? messages.undoneText : messages.redoneText, { kind, name }),
					),
				)
			},
			RevertFailed: ($, { by, kind }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.revertFailed, { by }),
							text: $.reads.intl.formatMessage(messages.revertFailedText, { by, kind }),
							type: 'error',
						},
					}),
				),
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
						: canOpenInFileEditor(item.name)
							? $.run(open($.props, $.model.path, item.path))
							: $.model,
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
							title: $.reads.intl.formatMessage(commonMessages.extractFailedLabel),
							text: reason,
							type: 'error',
						},
					}),
				),
			CheckedExtract: ($, { item, conflicts }) =>
				$.model.checking?.path !== item.path
					? $.model
					: conflicts.length === 0
						? $.evolve({ checking: null })
								.run(extract($.props, item))
								.send(Notifications, extractionStarted($.reads.intl))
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
			Read: ($, { path, text, lossy }) =>
				$.model.opened === path
					? $.evolve({ editing: { path, text, original: text, lossy } })
					: $.model,
			ReadImage: ($, { path, image }) => ($.model.opened === path ? $.evolve({ image }) : $.model),
			Searching: ($, { action }) =>
				$.evolve({ find: searchFile($.model.find, action, $.model.editing?.text ?? '') }),
			ClickedShare: ($) =>
				$.model.editing === null ? $.model : $.run(ShareFile.make({ text: $.model.editing.text })),
			SharedLog: ($) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.logShared),
							text: $.reads.intl.formatMessage(messages.logSharedText),
							type: 'success',
						},
					}),
				),
			Edited: ($, { text }) =>
				$.evolve({ editing: (editing) => (editing === null ? null : { ...editing, text }) }),
			ClickedReset: ($) =>
				$.evolve({
					editing: (editing) => (editing === null ? null : { ...editing, text: editing.original }),
				}),
			ClickedSave: ($) =>
				$.model.editing === null || !isUnsaved($.model.editing) || $.props.busy !== undefined
					? $.model
					: $.run(write($.props, $.model.editing)),
			Saved: ($, { path, text }) => {
				const { leaving, editing } = $.model
				const saved = $.evolve({
					leaving: leaving?.saving === true ? null : leaving,
					editing: editing?.path === path ? { ...editing, original: text } : editing,
				})
					.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.saved),
								text: $.reads.intl.formatMessage(messages.savedText),
								type: 'success',
							},
						}),
					)
					.emit(FileListEvents.Wrote({ path }))
				return leaving?.saving === true
					? saved.run(Router.Retry.make({ attempt: leaving.attempt }).pipe(Command.asNoop))
					: saved
			},
			ChoseFiles: ($, { files }) =>
				files.length === 0
					? $.model
					: $.run(
							CheckUpload.make({
								where: $.props.where,
								instanceId: $.props.instanceId,
								folder: $.model.path,
								uploads: files,
							}),
						),
			CheckedUpload: ($, { folder, uploads, conflicts }) =>
				conflicts.length === 0
					? $.run(uploadTo($.props, { folder, uploads }))
					: $.evolve({
							dialog: { _tag: 'UploadConflicts', folder, uploads, files: conflicts },
						}),
			FailedDelete: ($, { left, reason }) =>
				$.evolve({ selected: (selected) => [...new Set([...selected, ...left])] }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(failureTitles.Delete),
							text: reason,
							type: 'error',
						},
					}),
				),
			Deleted: ($) =>
				$.props.where._tag === 'Local'
					? $.model
					: $.send(
							Notifications,
							succeeded(
								$.reads.intl.formatMessage(messages.deleted),
								$.reads.intl.formatMessage(messages.deletedText),
							),
						),
			Done: ($, { action }) => {
				const t = $.reads.intl.formatMessage
				if (action._tag === 'Zip')
					return $.send(
						Notifications,
						succeeded(
							t(messages.zipCreated),
							action.request.target_type === 'ManyPaths'
								? t(messages.createdText, { name: `/${action.request.target}` })
								: undefined,
						),
					)
				if (
					$.props.where._tag === 'Local' ||
					(action._tag !== 'CreateFile' && action._tag !== 'CreateFolder')
				)
					return $.model
				return $.send(
					Notifications,
					succeeded(
						t(action._tag === 'CreateFile' ? messages.fileCreated : messages.folderCreated),
						t(messages.createdText, { name: nameOf(action.path) }),
					),
				)
			},
			Failed: ($, { failure, reason }) => {
				const text = failureTexts[failure]
				const told = $.evolve({ leaving: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(failureTitles[failure]),
							text: text === undefined ? reason : $.reads.intl.formatMessage(text),
							type: 'error',
						},
					}),
				)
				// A file that can't be read leaves nothing to show but its folder.
				return failure === 'Read' && $.model.editing === null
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
			model.opened === null &&
				HtmlSubscription.onDocument('keydown', ({ key, ctrl, meta, shift, editable }) =>
					(ctrl || meta) && !editable && key.toLowerCase() === 'z'
						? shift
							? Message.PressedRedo()
							: Message.PressedUndo()
						: undefined,
				),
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
			const shown = sortFileItems(searched(items, model.search), model.sort)
			const refused = isContentFolder(h.props.where, model.path)
				? intl.formatMessage(messages.managedContent)
				: h.props.busy
			const { opened } = model
			// The listing says whether the file can change, so nothing is typed before it is there.
			const openedReadOnly =
				refused !== undefined ||
				!AsyncResult.isSuccess(h.queries.files) ||
				model.editing?.lossy === true ||
				items.some((item) => item.path === opened && item.readOnly)
			const selected = shown.filter((item) => model.selected.includes(item.path))
			const allSelected = shown.length > 0 && selected.length === shown.length
			const { dialog } = model
			const problem = nameProblem(dialog, model.name, items)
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
							file:
								model.editing === null
									? undefined
									: {
											finding: model.find !== null,
											onFind: Message.Searching({ action: { _tag: 'Toggle' } }),
											onShare:
												opened !== null && isLog(opened) ? Message.ClickedShare() : undefined,
										},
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
							? model.image !== null
								? FileImage(h, { key: `image:${opened}`, props: { blob: model.image } })
								: FileEditor(h, {
										intl,
										name: nameOf(opened),
										text: model.editing?.text ?? null,
										readOnly: openedReadOnly,
										search: model.find,
										onEditor: AceEditorEvent.match({
											Changed: ({ value }) => Message.Edited({ text: value }),
											Save: () => Message.ClickedSave(),
											Find: () => Message.Searching({ action: { _tag: 'Toggle' } }),
											Replace: () => Message.Searching({ action: { _tag: 'OpenReplace' } }),
										}),
										onSearch: (action) => Message.Searching({ action }),
									})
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
													'card-surface @container relative flex flex-col overflow-clip rounded-[20px] bg-transparent shadow-sm',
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
													onFailure: () => h.div.class(BODY).children(ListFailed(h, intl)),
													// A search that finds nothing leaves only the header, as in Modrinth's.
													onSuccess: () =>
														items.length === 0
															? h.div.class(BODY).children(
																	EmptyState(h, {
																		icon: FolderIcon,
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
																			refused,
																			drag: model.drag,
																			menuOpen: model.menu === item.path,
																			rightClicked: model.rightClicked === item.path,
																		}),
																	),
																),
												}),
												drop.dragOver &&
													h.div
														.key('drop-overlay')
														.class(
															'absolute inset-0 flex items-center justify-center rounded-2xl bg-black/60 text-contrast shadow',
														)
														.children(
															h.div
																.class('text-center')
																.children(
																	UploadIcon(h)
																		.class('mx-auto h-16 w-16 shadow-2xl')
																		.attr('aria-hidden', 'true'),
																	h.p
																		.class('mt-2 text-xl')
																		.children(
																			intl.formatMessage(messages.dropToUpload, { type: 'files' }),
																		),
																),
														),
											),
								}),
					),
				}),
				opened === null &&
					selected.length > 0 &&
					SelectionBar(h, intl, selected, refused, h.props.where._tag === 'Core'),
				isUnsaved(model.editing) && UnsavedBar(h, intl, openedReadOnly, refused),
				UnsavedModal(h, intl, model.leaving?.saving === false, h.props.busy),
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
				NameModal(h, intl, dialog, model.name, {
					folder: model.path,
					// A taken archive name says so at once, anything else once it was submitted.
					problem: model.submitted || problem === messages.zipNameTaken ? problem : undefined,
				}),
				DeleteModal(h, intl, dialog._tag === 'Delete' ? dialog.items : []),
				Conflicts(
					h,
					intl,
					h.props.where,
					dialog._tag === 'Conflicts' || dialog._tag === 'UploadConflicts' ? dialog.files : null,
					{
						checking: model.checking?.slow === true,
						uploading: dialog._tag === 'UploadConflicts',
					},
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
				DeleteFiles.layer,
				CheckUpload.layer,
				SettleRefresh.layer,
				UseFilePath.layer,
				CheckExtract.layer,
				ShareFile.layer,
				ReadTextFile.layer,
				DownloadFile.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

/** A folder that failed to list, with the way back and another try. */
const ListFailed = (h: H, intl: VIntl) => {
	const title = intl.formatMessage(messages.errorTitle)
	return EmptyState(h, {
		icon: FileIcon,
		heading: title,
		description: intl.formatMessage(messages.errorMessage),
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
			'cursor-pointer appearance-none items-center justify-start truncate border-0 bg-transparent p-0 text-left font-semibold text-secondary hover:text-primary',
			cell === undefined ? 'flex gap-1.5' : `${cell} gap-1`,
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
		refused,
		drag,
		menuOpen,
		rightClicked,
	}: {
		readonly selected: boolean
		readonly index: number
		readonly last: boolean
		readonly local: boolean
		/** Why nothing in this folder can change. */
		readonly refused: string | undefined
		readonly drag: Drag | null
		readonly menuOpen: boolean
		readonly rightClicked: boolean
	},
) => {
	const t = intl.formatMessage
	const dragging = drag?.started === true
	const isSource = dragging && drag.item.path === item.path
	const isDropTarget = dragging && item.type === 'directory' && drag.target === item.path
	const formatBytes = useFormatBytes(intl)
	const zip = item.name.toLowerCase().endsWith('.zip')
	const folder = item.type === 'directory'
	const opens = folder || canOpenInFileEditor(item.name)
	const locked = item.readOnly ? t(messages.managedContent) : refused
	const readOnly = locked !== undefined
	const change = readOnly ? { disabled: true, tooltip: locked } : {}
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
		folder &&
			!local && {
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
			label: t(local ? messages.saveAs : commonMessages.downloadButton),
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
				button === 2
					? Message.RightClickedRow({ path: item.path })
					: button === 0 && !readOnly
						? Message.PressedRow({ item, x, y })
						: undefined,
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
		atPointer: rightClicked,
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
					.children(formatDate(intl, item.created)),
				h.span
					.class(MODIFIED_CELL, 'text-nowrap text-sm text-secondary')
					.children(formatDate(intl, item.modified)),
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

/** The modal that asks for a name or a folder: to create, rename, move or zip. */
const NameModal = (
	h: H,
	intl: VIntl,
	dialog: Dialog,
	name: string,
	{ folder, problem }: { readonly folder: string; readonly problem: MessageDescriptor | undefined },
) => {
	const t = intl.formatMessage
	const zip = dialog._tag === 'Zip'
	const typeOf = (type: InstanceFileItem['type']) =>
		t(type === 'directory' ? messages.folder : messages.file)
	const shown =
		dialog._tag === 'Create'
			? {
					header: t(messages.createHeader, { type: typeOf(dialog.kind) }),
					label: t(messages.nameLabel),
					placeholder: t(
						dialog.kind === 'file' ? messages.placeholderFile : messages.placeholderFolder,
					),
					icon: PlusIcon,
					submit: t(messages.createButton, { type: typeOf(dialog.kind) }),
				}
			: dialog._tag === 'Rename'
				? {
						header: t(messages.renameHeader, { name: dialog.item.name }),
						label: t(messages.newName),
						placeholder: undefined,
						icon: EditIcon,
						submit: t(commonMessages.renameButton),
					}
				: dialog._tag === 'Move'
					? {
							header: t(messages.moveHeader, { type: typeOf(dialog.item.type) }),
							label: t(messages.destinationPath),
							placeholder: t(messages.destinationPlaceholder),
							icon: RightArrowIcon,
							submit: t(commonMessages.moveButton),
						}
					: dialog._tag === 'Zip'
						? {
								header: t(messages.createZip),
								label: t(messages.zipName),
								placeholder: 'archive.zip',
								icon: FolderArchiveIcon,
								submit: t(messages.createZip),
							}
						: undefined
	return NewModal(h, {
		key: 'name',
		props: {
			open: shown !== undefined,
			header: shown?.header,
			maxWidth: '500px',
			noPadding: zip,
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.form
				.attr('id', 'file-name')
				.class('flex flex-col gap-6 md:min-w-[400px]', zip && 'px-6 pt-6')
				.on('submit', Message.Submitted())
				.children(
					dialog._tag === 'Move' &&
						h.div
							.class('flex flex-col gap-1')
							.children(
								h.span.class('font-semibold text-contrast').children(t(messages.currentLocation)),
								h.span.class('text-secondary').children(`/${join(folder, dialog.item.name)}`),
							),
					h.label.class('flex flex-col gap-2').children(
						h.span.class('font-semibold text-contrast').children(shown?.label ?? ''),
						Input(h, {
							key: 'name-input',
							value: name,
							placeholder: shown?.placeholder,
							wrapperClass: 'w-full',
							inputAttrs: { autofocus: '' },
							onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
						}),
						// A zip's line is always there, so the popup keeps its height as the name is typed.
						(zip || problem !== undefined) &&
							h.div
								.attr('aria-live', 'polite')
								.class('text-sm text-red', zip && 'min-h-5')
								.children(problem === undefined ? '' : t(problem)),
					),
				),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.ClosedDialog())
					.children(
						XIcon(h).class('h-5 w-5').attr('aria-hidden', 'true'),
						t(commonMessages.cancelButton),
					),
				Button(h, {
					type: 'colored',
					color: 'brand',
					nativeType: 'submit',
					disabled: problem !== undefined,
				})
					.attr('form', 'file-name')
					.children(
						(shown?.icon ?? PlusIcon)(h).class('h-5 w-5').attr('aria-hidden', 'true'),
						shown?.submit ?? '',
					),
			),
		},
	})
}

/** Asks before `items` go for good. */
const DeleteModal = (h: H, intl: VIntl, items: ReadonlyArray<InstanceFileItem>) => {
	const t = intl.formatMessage
	const [only] = items
	return NewModal(h, {
		key: 'delete',
		props: {
			open: only !== undefined,
			fade: 'danger',
			header: t(messages.deleteFileHeader),
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: Admonition(h, {
				type: 'critical',
				header:
					items.length > 1
						? t(messages.deleteManyHeader, { count: items.length })
						: t(messages.deleteHeader, { name: only?.name ?? '' }),
				body: t(
					items.length > 1
						? messages.deleteMany
						: only?.type === 'directory'
							? messages.deleteFolder
							: messages.deleteFile,
				),
			}).class('shadow-none md:min-w-[400px]'),
			actions: h.div
				.class('flex justify-end gap-2')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', Message.ClosedDialog())
						.children(
							XIcon(h).class('h-5 w-5').attr('aria-hidden', 'true'),
							t(commonMessages.cancelButton),
						),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', Message.ConfirmedDelete())
						.children(
							TrashIcon(h).class('h-5 w-5').attr('aria-hidden', 'true'),
							t(commonMessages.deleteLabel),
						),
				),
		},
	})
}

/** The bar over an edited file, in the look of `FloatingActionBar`, which counts a selection. */
const UnsavedBar = (h: H, intl: VIntl, readOnly: boolean, refused: string | undefined) =>
	h.div
		.key('unsaved')
		.attr('aria-live', 'polite')
		.class(
			'floating-action-bar pointer-events-none fixed bottom-0 left-[var(--left-bar-width,0px)] right-[var(--right-bar-width,0px)] z-20 p-4 drop-shadow-2xl',
		)
		.children(
			h.div
				.class(
					'pointer-events-auto mx-auto flex w-fit min-w-[min(560px,100%)] max-w-full items-center gap-1.5 rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)] md:max-w-[75%]',
				)
				.children(
					h.p
						.class('m-0 text-sm font-semibold md:text-base')
						.children(intl.formatMessage(messages.unsaved)),
					h.div.class('ml-auto flex gap-2').children(
						Button(h, { type: 'quiet' })
							.on('click', Message.ClickedReset())
							.children(HistoryIcon(h), intl.formatMessage(commonMessages.resetButton)),
						Tooltip(h, {
							key: 'save',
							text: refused,
							trigger: Button(h, { type: 'colored', color: 'brand', disabled: readOnly })
								.on('click', Message.ClickedSave())
								.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
						}),
					),
				),
		)

/** Asks what to do with an edited file's changes before leaving it. */
const UnsavedModal = (h: H, intl: VIntl, open: boolean, busy: string | undefined) =>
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
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.CanceledLeave())
					.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
				Button(h, { type: 'colored', color: 'red' })
					.on('click', Message.DiscardedChanges())
					.children(TrashIcon(h), intl.formatMessage(messages.discard)),
				Tooltip(h, {
					key: 'save',
					text: busy,
					trigger: Button(h, { type: 'colored', color: 'green', disabled: busy !== undefined })
						.on('click', Message.SavedBeforeLeaving())
						.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
				}),
			),
		},
	})

/** What can be done to the selected items. */
const SelectionBar = (
	h: H,
	intl: VIntl,
	selected: ReadonlyArray<InstanceFileItem>,
	refused: string | undefined,
	zips: boolean,
) =>
	FloatingActionBar(h, {
		intl,
		label: intl.formatMessage(commonMessages.selectionActionsLabel),
		count: selected.length,
		hideWhenModalOpen: false,
		onClear: Message.ClearedSelection(),
		actions: [
			zips &&
				Tooltip(h, {
					key: 'zip',
					text: refused,
					trigger: FloatingActionBarButton(h, {
						label: intl.formatMessage(messages.createZip),
						icon: FolderArchiveIcon,
						disabled: refused !== undefined,
					}).on('click', Message.OpenedDialog({ dialog: { _tag: 'Zip' } })),
				}),
			FloatingActionBarDivider(h),
			Tooltip(h, {
				key: 'delete',
				text: refused,
				trigger: FloatingActionBarButton(h, {
					label: intl.formatMessage(commonMessages.deleteLabel),
					icon: TrashIcon,
					color: 'red',
					interaction: 'filled',
					disabled: refused !== undefined || selected.some((item) => item.readOnly),
				}).on('click', Message.OpenedDialog({ dialog: { _tag: 'Delete', items: selected } })),
			}),
		],
	})

/** The files extracting a zip or uploading would replace, for the user to agree to before it does. */
const Conflicts = (
	h: H,
	intl: VIntl,
	where: Where,
	files: ReadonlyArray<string> | null,
	{ checking, uploading }: { readonly checking: boolean; readonly uploading: boolean },
) => {
	const t = intl.formatMessage
	const count = files?.length ?? 0
	return NewModal(h, {
		key: 'conflicts',
		props: {
			open: files !== null || checking,
			header: t(uploading ? messages.uploadConflictHeader : messages.conflictHeader),
			noPadding: true,
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: checking
				? h.div
						.class('flex w-[500px] max-w-full items-center gap-2 p-4 text-secondary')
						.children(SpinnerIcon(h).attr('aria-hidden', 'true'), t(messages.checkingConflicts))
				: h.div.class('max-w-[500px]').children(
						h.div.class('flex flex-col gap-4 p-4').children(
							Admonition(h, {
								type: 'warning',
								header: t(messages.conflictWarningHeader),
								body: uploading
									? t(messages.uploadConflictWarning, { count })
									: count > 100
										? t(messages.conflictWarningMany)
										: t(
												where._tag === 'Core'
													? messages.conflictWarningServer
													: messages.conflictWarning,
												{ count },
											),
							}).class('shadow-none'),
							count > 0 &&
								h.div
									.class('flex items-center gap-1')
									.children(
										MinusIcon(h).attr('aria-hidden', 'true'),
										t(messages.overwrittenCount, { count }),
									),
						),
						count > 0 &&
							h.ul
								.class(
									'm-0 flex max-h-[272px] flex-col overflow-y-auto border-0 border-y border-solid border-surface-5 bg-surface-2 p-4',
								)
								.children(
									(files ?? []).map((file, index) =>
										h.li
											.key(file)
											.class(
												'grid h-10 min-h-10 list-none grid-cols-[auto_minmax(0,1fr)] items-center gap-2',
											)
											.children(
												h.div
													.class('flex flex-col items-center justify-between')
													.attr('aria-hidden', 'true')
													.children(
														h.div.class('h-2 w-px'),
														MinusIcon(h).class('text-red'),
														h.div.class(
															'relative top-1 h-2 w-px',
															index === count - 1 ? 'bg-transparent' : 'bg-surface-5',
														),
													),
												Tooltip(h, {
													key: `path:${file}`,
													text: file,
													trigger: h.a
														.class(
															'min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium text-contrast',
														)
														.children(t(messages.overwriteFile, { path: file })),
												}),
											),
									),
								),
					),
			actions: h.div
				.class('flex justify-end gap-2 pt-4')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', Message.ClosedDialog())
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'brand', disabled: checking })
						.on('click', Message.ConfirmedOverwrite())
						.children(CheckIcon(h).attr('aria-hidden', 'true'), t(messages.overwrite)),
				),
		},
	})
}
