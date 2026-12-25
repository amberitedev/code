import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import ChevronUpIcon from '@modrinth/assets/icons/chevron-up.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { useFormatBytes } from '../../composables/format-bytes.ts'
import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { getDirectoryIcon, getFileIcon } from '../../utils/auto-icons.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { Checkbox } from './Checkbox.ts'

const messages = defineMessages({
	name: { id: 'files.table-header.name', defaultMessage: 'Name' },
	size: { id: 'files.table-header.size', defaultMessage: 'Size' },
	modified: { id: 'files.table-header.modified', defaultMessage: 'Modified' },
	itemCount: {
		id: 'files.row.item-count',
		defaultMessage: '{count, plural, one {# item} other {# items}}',
	},
	parentFolder: { id: 'files.row.parent-folder', defaultMessage: 'Parent folder' },
	emptyFolderTitle: {
		id: 'files.layout.empty-folder-title',
		defaultMessage: 'This folder is empty',
	},
})

export const FileTreeSelectItem = Schema.Struct({
	/** From the root, with `/` between folders. */
	path: Schema.String,
	/** A folder on its own stands for all it holds, until its files are items too. */
	type: Schema.optional(Schema.Literals(['directory', 'file'])),
	size: Schema.optional(Schema.Number),
	/** Seconds since 1970. */
	modified: Schema.optional(Schema.Number),
	disabled: Schema.Boolean,
	/** Why it can't be picked. */
	disabledTooltip: Schema.optional(Schema.String),
})
export type FileTreeSelectItem = typeof FileTreeSelectItem.Type

const SortField = Schema.Literals(['name', 'size', 'modified'])

interface Entry {
	readonly path: string
	readonly name: string
	readonly directory: boolean
	/** The files it stands for: itself, or everything in the folder that can be picked. */
	readonly files: ReadonlyArray<string>
	/** Bytes of a file, or how many entries a folder has, once known. */
	readonly size: number | undefined
	readonly modified: number | undefined
	readonly tooltip: string | undefined
}

/** The items that can be picked by themselves: files, and folders whose files aren't items. */
const leavesOf = (items: ReadonlyArray<FileTreeSelectItem>) =>
	items.filter(
		(item) =>
			item.type !== 'directory' || !items.some(({ path }) => path.startsWith(`${item.path}/`)),
	)

/** Whether `path` or a folder it is in was picked. */
const isPicked = (selected: ReadonlySet<string>, path: string) =>
	path.split('/').some((_, depth, names) => selected.has(names.slice(0, depth + 1).join('/')))

/** What the folder at `path` ('' for the root) holds: its folders, then its files. */
export const folderEntries = (
	items: ReadonlyArray<FileTreeSelectItem>,
	path: string,
): ReadonlyArray<Entry> => {
	const prefix = path === '' ? '' : `${path}/`
	const folders = new Map<
		string,
		{ files: Array<string>; children: Set<string>; modified: number | undefined }
	>()
	const files: Array<Entry> = []
	const listed = new Map(items.map((item) => [item.path, item]))
	for (const item of leavesOf(items)) {
		if (!item.path.startsWith(prefix)) continue
		const [name = '', ...rest] = item.path.slice(prefix.length).split('/')
		if (rest.length === 0 && item.type !== 'directory') {
			files.push({
				path: item.path,
				name,
				directory: false,
				files: item.disabled ? [] : [item.path],
				size: item.size,
				modified: item.modified,
				tooltip: item.disabled ? item.disabledTooltip : undefined,
			})
			continue
		}
		const folder = folders.get(name) ?? { files: [], children: new Set(), modified: undefined }
		if (!item.disabled) folder.files.push(item.path)
		if (rest[0] !== undefined) folder.children.add(rest[0])
		if (item.modified !== undefined) folder.modified = Math.max(folder.modified ?? 0, item.modified)
		folders.set(name, folder)
	}
	return [
		...[...folders].map(([name, folder]) => ({
			path: `${prefix}${name}`,
			name,
			directory: true,
			files: folder.files,
			size: folder.children.size === 0 ? undefined : folder.children.size,
			modified: listed.get(`${prefix}${name}`)?.modified ?? folder.modified,
			tooltip: undefined,
		})),
		...files,
	]
}

const Message = UiSchema.TaggedEnum({
	Sorted: { field: SortField },
	Opened: { path: Schema.String },
	Toggled: { files: Schema.Array(Schema.String), selected: Schema.Boolean },
})

export const FileTreeSelectEvents = UiSchema.TaggedEnum({
	/** The files picked now. The parent stores them in `selected`. */
	Changed: { selected: Schema.Array(Schema.String) },
	/** The folder shown now, for a parent that lists folders as they open. */
	Opened: { path: Schema.String },
})

// Each folder's list is keyed by its path, so opening one mounts it anew. The scroller is the root.
export const ScrollToTop = Mount.make('ScrollFileTreeToTop', {}, (list: HTMLElement) =>
	Effect.sync(() => {
		list.parentElement?.parentElement?.scrollTo({ top: 0 })
		return Component.noop
	}),
)

/** Picks files from a tree of folders, one folder at a time. */
export const FileTreeSelect = Html.component({
	name: 'FileTreeSelect',
	props: Schema.Struct({
		items: Schema.Array(FileTreeSelectItem),
		/** Paths of files, and of folders with all they hold. */
		selected: Schema.Array(Schema.String),
		/** Whether to show when each entry last changed. */
		showModified: Schema.optional(Schema.Boolean),
		/** Classes for the root, such as a height to scroll within. */
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ path: Schema.String, sort: SortField, descending: Schema.Boolean }),
	message: Message,
	events: FileTreeSelectEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ path: '', sort: 'name' as const, descending: false }),
	update: {
		Sorted: ($, { field }) =>
			$.evolve(
				$.model.sort === field
					? { descending: !$.model.descending }
					: { sort: field, descending: false },
			),
		Opened: ($, { path }) => $.evolve({ path }).emit(FileTreeSelectEvents.Opened({ path })),
		Toggled: ($, { files, selected }) => {
			// A picked folder becomes its files, so that one of them can be left out.
			const leaves = leavesOf($.props.items)
			const others = $.props.selected
				.flatMap((path) => {
					const held = leaves.filter((leaf) => leaf.path.startsWith(`${path}/`))
					return held.length === 0
						? [path]
						: held.flatMap((leaf) => (leaf.disabled ? [] : [leaf.path]))
				})
				.filter((path) => !files.includes(path))
			return $.emit(
				FileTreeSelectEvents.Changed({ selected: selected ? [...others, ...files] : others }),
			)
		},
	},
	view: (h, { path, sort, descending }) => {
		const t = h.reads.intl.formatMessage
		const formatBytes = useFormatBytes(h.reads.intl)
		const formatModified = useFormatDateTime(h.reads.intl, {
			year: '2-digit',
			month: '2-digit',
			day: '2-digit',
			hour: 'numeric',
			minute: 'numeric',
		})
		const { items, showModified = false } = h.props
		const selected = new Set(h.props.selected)
		const byName = (a: Entry, b: Entry) =>
			a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
		const direction = descending ? -1 : 1
		const entries = folderEntries(items, path).toSorted(
			(a, b) =>
				Number(b.directory) - Number(a.directory) ||
				direction * (sort === 'name' ? byName(a, b) : (b[sort] ?? 0) - (a[sort] ?? 0)),
		)
		const rootRows = folderEntries(items, '').length
		const rows = entries.length + (path === '' ? 0 : 1) + (entries.length === 0 ? 1 : 0)
		const background = (index: number) => (index % 2 === 0 ? 'bg-surface-2' : 'bg-surface-1.5')
		/** Whether all of `files` are picked, and whether only some are. */
		const picked = (files: ReadonlyArray<string>) => {
			const count = files.filter((file) => isPicked(selected, file)).length
			return { all: count > 0 && count === files.length, some: count > 0 && count < files.length }
		}
		const visible = entries.flatMap((entry) => entry.files)
		const visiblePicked = picked(visible)
		const sortButton = (field: typeof SortField.Type, label: string) =>
			h.button
				.attr('type', 'button')
				.class(
					'appearance-none items-center border-0 bg-transparent p-0 font-medium hover:text-contrast',
					field === 'name' ? 'flex min-w-0 gap-1.5' : 'hidden gap-1 text-left sm:flex',
					field === 'size' && 'w-[92px]',
					field === 'modified' && 'w-[132px]',
					sort === field ? 'text-contrast' : 'text-primary',
				)
				.on('click', Message.Sorted({ field }))
				.children(
					h.span.class('min-w-0 truncate').children(label),
					sort === field &&
						(descending ? ChevronDownIcon(h) : ChevronUpIcon(h))
							.class('size-5 shrink-0')
							.attr('aria-hidden', 'true'),
				)

		const tree = h.div.class('flex w-full min-w-0 flex-col overflow-clip').children(
			h.div
				.class(
					'flex w-full min-w-0 select-none flex-row items-center justify-between bg-surface-3 p-3 font-medium',
				)
				.children(
					h.div.class('flex min-w-0 flex-1 items-center gap-2.5').children(
						Checkbox(h, {
							key: 'all',
							value: visiblePicked.all,
							indeterminate: visiblePicked.some,
							disabled: visible.length === 0,
							description: t(messages.name),
							onInput: () => Message.Toggled({ files: visible, selected: !visiblePicked.all }),
						}),
						sortButton('name', t(messages.name)),
					),
					h.div
						.class('ml-2 flex shrink-0 items-center gap-4')
						.children(
							sortButton('size', t(messages.size)),
							showModified && sortButton('modified', t(messages.modified)),
							h.span.class('size-5 shrink-0').attr('aria-hidden', 'true'),
						),
				),
			h.div
				.key(`folder:${path}`)
				.class('flex w-full min-w-0 flex-col')
				.onMount(ScrollToTop())
				.children(
					path !== '' &&
						h.div
							.attrs({ role: 'button', tabindex: '0' })
							.class(
								'group flex w-full min-w-0 cursor-pointer select-none items-center gap-2.5 border-0 border-t border-solid border-surface-4 bg-surface-2 p-3 text-left hover:bg-surface-2.5 focus:!outline-none',
							)
							.on('click', Message.Opened({ path: path.split('/').slice(0, -1).join('/') }))
							.on('keydown', ({ key }) =>
								key === 'Enter'
									? Message.Opened({ path: path.split('/').slice(0, -1).join('/') })
									: undefined,
							)
							.children(
								h.span.class('size-5 shrink-0').attr('aria-hidden', 'true'),
								h.div
									.class('flex size-5 shrink-0 items-center justify-center text-secondary')
									.children(
										UndoIcon(h).class(
											'size-5 group-hover:text-contrast group-focus-visible:text-contrast',
										),
									),
								h.span
									.class(
										'min-w-0 flex-1 truncate text-primary group-hover:text-contrast group-focus-visible:text-contrast',
									)
									.children(t(messages.parentFolder)),
							),
					entries.length === 0 &&
						h.div
							.class('flex items-center gap-2.5 bg-surface-2 p-3 text-primary')
							.children(
								FileIcon(h).class('size-5 shrink-0'),
								h.span.children(t(messages.emptyFolderTitle)),
							),
					...entries.map((entry, index) => {
						const { all, some } = picked(entry.files)
						const disabled = entry.files.length === 0
						const toggle = Message.Toggled({ files: entry.files, selected: !all })
						const press = entry.directory
							? Message.Opened({ path: entry.path })
							: disabled
								? undefined
								: toggle
						return h.div
							.key(entry.path)
							.attrs({ role: 'button', tabindex: '0' })
							.class(
								'group flex w-full min-w-0 select-none items-center gap-2.5 border-0 border-t border-solid border-surface-4 p-3 text-left focus:!outline-none',
								background(index + (path === '' ? 0 : 1)),
								disabled && !entry.directory
									? 'relative cursor-not-allowed opacity-50'
									: 'cursor-pointer hover:bg-surface-2.5',
							)
							.on('click', () => press)
							.on('keydown', ({ key }) => (key === 'Enter' ? press : undefined))
							.children(
								// Only the innermost handler gets a click, so the row never sees one on the tick.
								h.span
									.class('flex shrink-0')
									.on('click', () => undefined)
									.children(
										Checkbox(h, {
											key: entry.path,
											value: all,
											indeterminate: some,
											disabled,
											description: entry.name,
											onInput: () => toggle,
										}),
									),
								h.div
									.class('flex size-5 shrink-0 items-center justify-center text-secondary')
									.children(
										(entry.directory ? getDirectoryIcon : getFileIcon)(entry.name)(h).class(
											'size-5 group-hover:text-contrast group-focus-visible:text-contrast',
										),
									),
								Tooltip(h, {
									key: `name:${entry.path}`,
									text: entry.name,
									truncated: true,
									trigger: h.a
										.class(
											'no-click-animation min-w-0 flex-1 truncate text-primary no-underline group-hover:text-contrast group-focus-visible:text-contrast',
										)
										.children(entry.name),
								}),
								h.div.class('ml-2 flex shrink-0 items-center gap-4').children(
									h.span
										.class('hidden w-[92px] truncate text-left text-primary sm:block')
										.children(
											entry.size === undefined
												? ''
												: entry.directory
													? t(messages.itemCount, { count: entry.size })
													: formatBytes(entry.size),
										),
									showModified &&
										h.span
											.class('hidden w-[132px] truncate text-left text-primary sm:block')
											.children(
												entry.modified === undefined
													? ''
													: formatModified(new Date(entry.modified * 1000)),
											),
									ChevronRightIcon(h)
										.class(
											'size-5 shrink-0 text-secondary group-hover:text-contrast group-focus-visible:text-contrast',
											!entry.directory && 'invisible',
										)
										.attr('aria-hidden', 'true'),
								),
								// A tooltip needs a link or a button, which the row can't be around its checkbox.
								entry.tooltip !== undefined &&
									Tooltip(h, {
										key: `disabled:${entry.path}`,
										text: entry.tooltip,
										trigger: h.a.class('no-click-animation absolute inset-0 cursor-not-allowed'),
									}),
							)
					}),
					// A folder is never shorter than the root, so opening one does not move the modal.
					...Array.from({ length: Math.max(0, rootRows - rows) }, (_, row) =>
						h.div
							.key(`filler:${row}`)
							.attr('aria-hidden', 'true')
							.class(
								'flex w-full min-w-0 select-none items-center gap-2.5 border-0 border-t border-solid border-surface-4 p-3 text-left',
								background(rows + row),
							)
							.children(h.span.class('min-w-0 flex-1 truncate opacity-0').children('.')),
					),
				),
		)
		return h.div.class(h.props.class).children(tree)
	},
})
