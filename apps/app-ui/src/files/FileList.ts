import { InstanceFileItem } from '@amberite/contracts/engine'
import { type EngineClient, Where } from '@amberite/client-runtime/instances'
import {
	InstanceFiles,
	InstanceFilesTag,
} from '@amberite/client-runtime/queries/content/InstanceFiles'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { IconButton } from '@amberite/effect-ui/components/base/buttons/IconButton'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { FloatingMenu } from '@amberite/effect-ui/components/floating/FloatingMenu'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import FolderIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HomeIcon from '@modrinth/assets/icons/home.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { MenuItem } from '../content/components/ContentRow.ts'
import { engines, onEngine } from '../content/engineCall.ts'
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
})

/** A change to an instance's files. */
const FileAction = Schema.TaggedUnion({
	CreateFile: { path: Schema.String },
	CreateFolder: { path: Schema.String },
	Move: { source: Schema.String, destination: Schema.String },
	Delete: { path: Schema.String, recursive: Schema.Boolean },
	Extract: { path: Schema.String },
	Write: { path: Schema.String, text: Schema.String },
	Upload: { folder: Schema.String, files: Schema.Array(Schema.instanceOf(File)) },
})
type FileAction = typeof FileAction.Type

const Dialog = Schema.TaggedUnion({
	None: {},
	Create: { kind: Schema.Literals(['file', 'directory']) },
	Rename: { item: InstanceFileItem },
	Move: { item: InstanceFileItem },
	Delete: { item: InstanceFileItem },
})
type Dialog = typeof Dialog.Type

const Editing = Schema.Struct({
	path: Schema.String,
	name: Schema.String,
	text: Schema.String,
	original: Schema.String,
})

const Message = UiSchema.TaggedEnum({
	Opened: { path: Schema.String },
	Searched: { search: Schema.String },
	Sorted: { field: FileSortField },
	OpenedDialog: { dialog: Dialog },
	ClosedDialog: {},
	TypedName: { name: Schema.String },
	Submitted: {},
	ConfirmedDelete: {},
	ClickedItem: { item: InstanceFileItem },
	ClickedDownload: { item: InstanceFileItem },
	ClickedExtract: { item: InstanceFileItem },
	Read: { path: Schema.String, name: Schema.String, text: Schema.String },
	Edited: { text: Schema.String },
	ClickedSave: {},
	ClosedEditor: {},
	ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	Done: { action: Schema.String },
	Failed: { title: Schema.String, reason: Schema.String },
	Ignored: {},
})

const At = { where: Where, instanceId: Schema.String }

/** `name` inside `folder`, the instance's own folder when `""`. */
const join = (folder: string, name: string) =>
	[folder, name.replace(/^[\\/]+/, '')].filter((part) => part !== '').join('/')

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')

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
			return yield* engine.DeleteInstanceFile({ instanceId, ...action })
		case 'Extract':
			yield* engine.ExtractInstanceZip({
				instanceId,
				path: action.path,
				target: null,
				overrideConflicts: false,
				dryRun: false,
			})
			return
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
	}
})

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
							onSuccess: () => Message.Done({ action: action._tag }),
							onFailure: (error) => Message.Failed({ title: 'failed', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Reads a file as text, for the editor. */
class ReadTextFile extends Command.Service<ReadTextFile>()('files/ReadTextFile', {
	args: { ...At, path: Schema.String, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, path, name }) =>
					onEngine(where, (engine) => readAll(engine, instanceId, path)).pipe(
						Effect.flatMap((blob) => Effect.promise(() => blob.text())),
						Effect.match({
							onSuccess: (text) => Message.Read({ path, name, text }),
							onFailure: (error) => Message.Failed({ title: 'open', reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Saves a file of the instance through the page's own download. */
class DownloadFile extends Command.Service<DownloadFile>()('files/DownloadFile', {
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
							const link = Object.assign(document.createElement('a'), { href: url, download: name })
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

const formatSize = (bytes: number) =>
	new Intl.NumberFormat(undefined, {
		style: 'unit',
		unit: 'byte',
		notation: 'compact',
		unitDisplay: 'narrow',
	}).format(bytes)

const formatDate = (seconds: number) =>
	new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
		seconds * 1000,
	)

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_7rem_11rem_11rem_3rem] items-center gap-x-4 px-4'

/**
 * An instance's files, wherever the instance lives: a folder at a time, with creating, renaming,
 * moving, deleting, extracting, uploading (also by drop), downloading and editing text files.
 */
export const FileList = Html.component({
	name: 'FileList',
	props: Schema.Struct(At),
	model: Schema.Struct({
		path: Schema.String,
		search: Schema.String,
		sort: FileSortState,
		dialog: Dialog,
		name: Schema.String,
		editing: Schema.NullOr(Editing),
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
		}),
		update: {
			Opened: ($, { path }) => $.evolve({ path, search: '', editing: null }),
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
								: '',
				}),
			ClosedDialog: ($) => $.evolve({ dialog: { _tag: 'None' } }),
			TypedName: ($, { name }) => $.evolve({ name }),
			Submitted: ($) => {
				const { dialog, name, path } = $.model
				const action: FileAction | undefined =
					dialog._tag === 'Create'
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
				return $.evolve({ dialog: { _tag: 'None' } }).run(
					ChangeFiles.make({ where: $.props.where, instanceId: $.props.instanceId, action }),
				)
			},
			ConfirmedDelete: ($) => {
				const { dialog } = $.model
				if (dialog._tag !== 'Delete') return $.model
				return $.evolve({ dialog: { _tag: 'None' } }).run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: {
							_tag: 'Delete',
							path: dialog.item.path,
							recursive: dialog.item.type === 'directory',
						},
					}),
				)
			},
			ClickedItem: ($, { item }) =>
				item.type === 'directory'
					? $.evolve({ path: item.path, search: '' })
					: $.run(
							ReadTextFile.make({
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
				$.run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: { _tag: 'Extract', path: item.path },
					}),
				),
			Read: ($, { path, name, text }) =>
				$.evolve({ editing: { path, name, text, original: text } }),
			Edited: ($, { text }) =>
				$.evolve({ editing: (editing) => (editing === null ? null : { ...editing, text }) }),
			ClickedSave: ($) => {
				const { editing } = $.model
				if (editing === null) return $.model
				return $.evolve({ editing: { ...editing, original: editing.text } }).run(
					ChangeFiles.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						action: { _tag: 'Write', path: editing.path, text: editing.text },
					}),
				)
			},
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
			Done: ($, { action }) =>
				action === 'Write'
					? $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: $.reads.intl.formatMessage(messages.saved),
									type: 'success',
								},
							}),
						)
					: $.model,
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
			Ignored: ($) => $.model,
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const segments = model.path === '' ? [] : model.path.split('/')
			return h.div.class('flex flex-col gap-4 pb-6').children(
				Navbar(h, intl, model.search, segments, model.editing?.name),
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
											'overflow-clip rounded-xl border border-solid border-surface-4 shadow-sm data-[drag-over]:border-brand',
										),
									)
									.children(
										h.div
											.class(COLUMNS, 'h-12 bg-surface-3 font-semibold text-secondary')
											.children(
												SortHeader(h, intl.formatMessage(messages.name), 'name', model.sort),
												SortHeader(h, intl.formatMessage(messages.size), 'size', model.sort),
												SortHeader(h, intl.formatMessage(messages.created), 'created', model.sort),
												SortHeader(
													h,
													intl.formatMessage(messages.modified),
													'modified',
													model.sort,
												),
												h.span,
											),
										AsyncResult.match(h.queries.files, {
											onInitial: () => h.div.class('h-24'),
											onFailure: ({ cause }) =>
												EmptyState(h, {
													type: 'no-documents',
													heading: intl.formatMessage(messages.errorTitle),
													description: String(cause),
												}),
											onSuccess: ({ value }) => {
												const shown = sortFileItems(
													value.filter((item) =>
														item.name.toLowerCase().includes(model.search.toLowerCase()),
													),
													model.sort,
												)
												return shown.length === 0
													? EmptyState(h, {
															type: 'empty-inbox',
															heading: intl.formatMessage(messages.emptyTitle),
															description: intl.formatMessage(messages.emptyDescription),
														})
													: h.div
															.class('flex flex-col divide-y divide-surface-4 bg-surface-2')
															.children(shown.map((item) => Row(h, intl, item)))
											},
										}),
									),
						}),
				CreateOrRename(h, intl, model.dialog, model.name),
				ConfirmModal(h, {
					key: 'delete',
					props: {
						open: model.dialog._tag === 'Delete',
						title: intl.formatMessage(messages.deleteHeader, {
							name: model.dialog._tag === 'Delete' ? model.dialog.item.name : '',
						}),
						description: intl.formatMessage(
							model.dialog._tag === 'Delete' && model.dialog.item.type === 'directory'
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
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				InstanceFiles.layer,
				ChangeFiles.layer,
				ReadTextFile.layer,
				DownloadFile.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

/** Home, the folders down to the one open, search and the create menu. */
const Navbar = (
	h: H,
	intl: VIntl,
	search: string,
	segments: ReadonlyArray<string>,
	editing: string | undefined,
) =>
	h.header.class('flex items-center justify-between gap-2').children(
		h.nav.class('flex min-w-0 items-center gap-1 text-contrast').children(
			IconButton(h, { label: intl.formatMessage(messages.backToHome) })
				.class('mr-2 bg-surface-4')
				.on('click', Message.Opened({ path: '' }))
				.children(HomeIcon(h)),
			segments.map((segment, index) =>
				h.span
					.key(`${index}:${segment}`)
					.class('flex shrink-0 items-center')
					.children(
						Button(h, { type: 'quiet' })
							.class(index === segments.length - 1 && editing === undefined && '!text-contrast')
							.on('click', Message.Opened({ path: segments.slice(0, index + 1).join('/') }))
							.children(segment),
						(index < segments.length - 1 || editing !== undefined) &&
							ChevronRightIcon(h).class('size-4 text-secondary'),
					),
			),
			editing !== undefined && h.span.class('px-2 font-semibold').children(editing),
		),
		editing === undefined &&
			h.div.class('flex items-center gap-2').children(
				FileDrop(h, {
					key: 'upload',
					props: { multiple: true },
					onEmit: {
						Picked: ({ files }) => Message.ChoseFiles({ files }),
						Rejected: () => undefined,
					},
					view: (drop) =>
						drop
							.trigger(Button(h, { type: 'outlined' }))
							.children(UploadIcon(h), intl.formatMessage(messages.uploadFile)),
				}),
				Input(h, {
					key: 'search',
					value: search,
					icon: SearchIcon,
					type: 'search',
					size: 'medium',
					placeholder: intl.formatMessage(messages.searchFiles),
					onInput: (value) => Message.Searched({ search: String(value ?? '') }),
				}),
				FloatingMenu(h, {
					key: 'create',
					props: {
						label: intl.formatMessage(messages.createNew),
						align: 'end',
						closeOnClick: true,
						class:
							'inline-flex h-10 items-center gap-2 rounded-xl border-0 bg-brand px-4 font-semibold text-[var(--color-accent-contrast)]',
					},
					slots: {
						default: [PlusIcon(h).class('size-5'), intl.formatMessage(messages.createNew)],
						popper: h.div.class('flex flex-col gap-1 p-1').children(
							MenuItem(h)
								.on('click', Message.OpenedDialog({ dialog: { _tag: 'Create', kind: 'file' } }))
								.children(FileIcon(h).class('size-5'), intl.formatMessage(messages.newFile)),
							MenuItem(h)
								.on(
									'click',
									Message.OpenedDialog({ dialog: { _tag: 'Create', kind: 'directory' } }),
								)
								.children(FolderIcon(h).class('size-5'), intl.formatMessage(messages.newFolder)),
						),
					},
				}),
			),
	)

const SortHeader = (h: H, label: string, field: FileSortField, sort: FileSortState) =>
	h.button
		.attr('type', 'button')
		.attr(
			'aria-sort',
			sort.sortField === field ? (sort.sortDesc ? 'descending' : 'ascending') : 'none',
		)
		.class(
			'cursor-pointer truncate border-0 bg-transparent p-0 text-left font-semibold text-secondary hover:text-contrast',
			sort.sortField === field && '!text-contrast',
		)
		.on('click', Message.Sorted({ field }))
		.children(label)

const Row = (h: H, intl: VIntl, item: InstanceFileItem) => {
	const actions = [
		item.name.toLowerCase().endsWith('.zip') &&
			MenuItem(h)
				.on('click', Message.ClickedExtract({ item }))
				.children(intl.formatMessage(commonMessages.extractButton)),
		!item.readOnly &&
			MenuItem(h)
				.on('click', Message.OpenedDialog({ dialog: { _tag: 'Rename', item } }))
				.children(intl.formatMessage(commonMessages.renameButton)),
		!item.readOnly &&
			MenuItem(h)
				.on('click', Message.OpenedDialog({ dialog: { _tag: 'Move', item } }))
				.children(intl.formatMessage(commonMessages.moveButton)),
		item.type === 'file' &&
			MenuItem(h)
				.on('click', Message.ClickedDownload({ item }))
				.children(intl.formatMessage(commonMessages.downloadButton)),
		!item.readOnly &&
			MenuItem(h)
				.class('!text-red')
				.on('click', Message.OpenedDialog({ dialog: { _tag: 'Delete', item } }))
				.children(intl.formatMessage(commonMessages.deleteLabel)),
	].filter((action) => action !== false)
	return h.div
		.key(item.path)
		.class(COLUMNS, 'h-12 hover:bg-surface-3')
		.children(
			h.button
				.attr('type', 'button')
				.class(
					'flex min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left font-semibold text-contrast hover:underline',
				)
				.on('click', Message.ClickedItem({ item }))
				.children(
					(item.type === 'directory' ? FolderIcon : FileIcon)(h).class(
						'size-5 shrink-0 text-secondary',
					),
					h.span.class('truncate').children(item.name),
				),
			h.span
				.class('truncate text-secondary tabular-nums')
				.children(
					item.type === 'directory'
						? intl.formatMessage(messages.itemCount, { count: item.count ?? 0 })
						: formatSize(item.size ?? 0),
				),
			h.span.class('truncate text-secondary tabular-nums').children(formatDate(item.created)),
			h.span.class('truncate text-secondary tabular-nums').children(formatDate(item.modified)),
			actions.length > 0 &&
				FloatingMenu(h, {
					key: `more:${item.path}`,
					props: {
						label: intl.formatMessage(commonMessages.moreOptionsButton),
						align: 'end',
						closeOnClick: true,
						class:
							'inline-flex size-9 items-center justify-center rounded-full border-0 bg-transparent text-primary hover:bg-button-bg',
					},
					slots: {
						default: MoreVerticalIcon(h).class('size-5'),
						popper: h.div.class('flex flex-col gap-1 p-1').children(actions),
					},
				}),
		)
}

/** One modal for naming a new file or folder, renaming, and picking where to move. */
const CreateOrRename = (h: H, intl: VIntl, dialog: Dialog, name: string) => {
	const open = dialog._tag === 'Create' || dialog._tag === 'Rename' || dialog._tag === 'Move'
	const kind =
		dialog._tag === 'Create'
			? dialog.kind
			: dialog._tag === 'Rename' || dialog._tag === 'Move'
				? dialog.item.type
				: 'file'
	const type = intl.formatMessage(kind === 'directory' ? messages.folder : messages.file)
	const header =
		dialog._tag === 'Rename'
			? intl.formatMessage(messages.renameHeader, { name: dialog.item.name })
			: dialog._tag === 'Move'
				? intl.formatMessage(messages.moveHeader, { type })
				: intl.formatMessage(messages.createHeader, { type })
	const submit =
		dialog._tag === 'Create'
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
					dialog._tag === 'Move' &&
						h.label
							.class('font-semibold text-contrast')
							.children(intl.formatMessage(messages.moveLabel)),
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
							disabled: name.trim() === '',
						}).children(submit),
					),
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
				.children(editing.text !== editing.original ? intl.formatMessage(messages.unsaved) : ''),
			h.div.class('flex gap-2').children(
				Button(h, { type: 'outlined' })
					.on('click', Message.ClosedEditor())
					.children(intl.formatMessage(commonMessages.closeButton)),
				Button(h, { type: 'colored', color: 'brand', disabled: editing.text === editing.original })
					.on('click', Message.ClickedSave())
					.children(SaveIcon(h), intl.formatMessage(commonMessages.saveButton)),
			),
		),
		h.textarea
			.attr('spellcheck', 'false')
			.attr('aria-label', editing.name)
			.class(
				'h-[60vh] w-full resize-none rounded-xl border border-solid border-surface-4 bg-surface-2 p-4 font-mono text-sm text-contrast',
			)
			.prop('value', editing.text)
			.on('input', ({ value }) => Message.Edited({ text: value })),
	)
