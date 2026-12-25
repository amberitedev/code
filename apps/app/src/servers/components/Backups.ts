import type { Backup, OperationType } from '@amberite/contracts/core'
import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { dangerous, ServerBackups } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import {
	FloatingActionBar,
	FloatingActionBarButton,
} from '@amberite/ui/components/base/FloatingActionBar'
import { Table } from '@amberite/ui/components/base/Table'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { I18n } from '@amberite/ui/providers/i18n'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import IssuesIcon from '@modrinth/assets/icons/issues.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { ErrorInformationCard } from '@amberite/ui/components/base/ErrorInformationCard'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { DownloadFromCore, Transfer } from '../files.ts'
import { answer } from '../servers.ts'
import { AutoBadge, BackupPreviewList } from './BackupPreviewList.ts'
import { BackupSlots } from './BackupSlots.ts'

/** The question that is open. `backupIds` stays while it closes, so its text does not change. */
const Dialog = Schema.Struct({
	open: Schema.Boolean,
	kind: Schema.Literals(['create', 'rename', 'restore', 'delete']),
	backupIds: Schema.Array(Schema.String),
})

const SortColumn = Schema.Literals(['name', 'created'])
const SortDirection = Schema.Literals(['asc', 'desc'])

const Message = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	Sorted: { column: SortColumn, direction: SortDirection },
	Selected: { ids: Schema.Array(Schema.String), anchor: Schema.NullOr(Schema.String) },
	/** `menu` is the create button's, or a row's in the table or the narrow list. */
	ToggledMenu: { menu: Schema.String, open: Schema.Boolean },
	Asked: { kind: Dialog.fields.kind, backupIds: Schema.Array(Schema.String), name: Schema.String },
	ClosedDialog: {},
	UpdatedName: { name: Schema.String },
	/** The name to use when none is typed. */
	SubmittedBackup: { fallback: Schema.String },
	SubmittedRename: { fallback: Schema.String },
	ConfirmedRestore: {},
	ConfirmedDelete: {},
	ClickedRetry: {},
	ClickedDownloadWorld: {},
	ClickedDownload: { backupId: Schema.String, name: Schema.String },
	Downloaded: { transfer: Transfer },
	Reloaded: {},
	Finished: { kind: Dialog.fields.kind },
	Failed: { kind: Dialog.fields.kind, title: Schema.String, message: Schema.String },
})

const target = { coreId: Schema.String, serverId: Schema.String }

const match = (kind: typeof Dialog.Type.kind, title: string) =>
	answer(
		() => Message.Finished({ kind }),
		(message) => Message.Failed({ kind, title, message }),
	)

/** Reads the server's backups again. */
class ReloadBackups extends Command.Service<ReloadBackups>()('servers/ReloadBackups', {
	args: target,
	success: Message,
	invalidates: (args) => [ServerBackups.entry(args)],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Reloaded())))
}

export class CreateServerBackup extends Command.Service<CreateServerBackup>()(
	'servers/CreateBackup',
	{
		args: { ...target, name: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, name }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.CreateBackup({ serverId, name })),
					).pipe(match('create', 'Error creating backup')),
		),
	)
}

class RenameServerBackup extends Command.Service<RenameServerBackup>()('servers/RenameBackup', {
	args: { ...target, backupId: Schema.String, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, ...args }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.RenameBackup(args)),
					).pipe(match('rename', 'Error renaming backup')),
		),
	)
}

export class RestoreServerBackup extends Command.Service<RestoreServerBackup>()(
	'servers/RestoreBackup',
	{ args: { ...target, backupId: Schema.String }, success: Message },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, serverId, backupId }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const core = yield* cores.client(coreId)
						return yield* core.RestoreBackup({ serverId, backupId }, yield* dangerous(coreId))
					}),
				).pipe(
					Effect.provideService(Backend, backend),
					match('restore', 'Failed to restore backup'),
				)
		}),
	)
}

const couldNotDelete = (count: number) =>
	count === 1 ? 'Failed to delete backup' : `Failed to delete ${count} backups`

/** Deletes backups; when it fails, says how many are still there. */
export const deleteBackups = Effect.fn('servers.deleteBackups')(
	function* (coreId: string, serverId: string, backupIds: ReadonlyArray<string>) {
		const core = yield* (yield* Cores).client(coreId)
		// The Core stops at the first backup it can't delete, with the ones before it gone.
		const failed = Effect.fnUntraced(function* ({ message }: Error) {
			const queue = yield* core
				.WatchBackups({ serverId })
				.pipe(Stream.runHead, Effect.orElseSucceed(Option.none))
			const left = Option.match(queue, {
				onNone: () => backupIds,
				onSome: ({ backups }) =>
					backupIds.filter((id) => backups.some((backup) => backup.id === id)),
			}).length
			return left === 0
				? Message.Finished({ kind: 'delete' })
				: Message.Failed({ kind: 'delete', title: couldNotDelete(left), message })
		})
		return yield* core
			.DeleteBackups({ serverId, backupIds }, yield* dangerous(coreId))
			.pipe(
				Effect.as(Message.Finished({ kind: 'delete' })),
				Effect.catchTags({ NotFound: failed, ServerBusy: failed }),
			)
	},
	Effect.scoped,
	(effect, _coreId, _serverId, backupIds) =>
		Effect.catchCause(effect, (cause) =>
			Effect.succeed(
				Message.Failed({
					kind: 'delete',
					title: couldNotDelete(backupIds.length),
					message: causeMessage(cause),
				}),
			),
		),
)

export class DeleteServerBackups extends Command.Service<DeleteServerBackups>()(
	'servers/DeleteBackups',
	{ args: { ...target, backupIds: Schema.Array(Schema.String) }, success: Message },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Cores | Backend>(),
			(services) =>
				({ coreId, serverId, backupIds }) =>
					Effect.provide(deleteBackups(coreId, serverId, backupIds), services),
		),
	)
}

/** Who asked for the backup, when a person did. */
const creator = (backup: Backup) =>
	backup.history.find((operation) => operation.operationType === 'create' && operation.user)?.user

type Person = NonNullable<ReturnType<typeof creator>>

const many = (count: number) => (count === 1 ? 'backup' : `${count} backups`)

const DEFAULT_ORDER = { column: 'created', direction: 'desc' } as const

type Model = {
	readonly search: string
	readonly order: { readonly column: 'name' | 'created'; readonly direction: 'asc' | 'desc' }
	readonly selected: { readonly ids: ReadonlyArray<string>; readonly anchor: string | null }
	readonly menu: string | null
	readonly dialog: typeof Dialog.Type
	readonly name: string
}

const LONG_DATE = { dateStyle: 'long', timeStyle: 'short' } as const

const History = (
	h: Html.H<typeof Message.Type>,
	{
		intl,
		rows,
		model,
		blocked,
	}: {
		readonly intl: VIntl
		readonly rows: ReadonlyArray<Backup>
		readonly model: Model
		/** Why nothing can be restored now. */
		readonly blocked: string | undefined
	},
) => {
	const ago = useRelativeTime(intl)
	const formatDate = useFormatDateTime(intl, LONG_DATE)
	const isId = Schema.is(Schema.String)
	const created = (key: string, { id, createdAt }: Backup) => {
		const date = DateTime.toDateUtc(createdAt)
		return Tooltip(h, {
			key: `${key}:${id}`,
			text: formatDate(date),
			trigger: h.a.attr('tabindex', '0').class('shrink-0 whitespace-nowrap').children(ago(date)),
		})
	}
	const person = (key: string, { username, avatarUrl }: Person, size: string) => [
		Avatar(h, {
			key,
			props: {
				src: avatarUrl,
				alt: `${username}'s avatar`,
				tintBy: username,
				size,
				circle: true,
				noShadow: true,
			},
		}),
		h.span.class('min-w-0 truncate font-medium').children(username),
	]
	const restore = (backup: Backup) =>
		Message.Asked({ kind: 'restore', backupIds: [backup.id], name: '' })
	const more = (list: 'table' | 'narrow', row: Backup) => {
		const menu = `${list}:${row.id}`
		return ActionMenu(h, {
			key: menu,
			label: `More options for ${row.name}`,
			open: model.menu === menu,
			onOpenChange: (open) => Message.ToggledMenu({ menu, open }),
			options: [
				{
					id: 'download',
					label: 'Download',
					icon: DownloadIcon,
					onPick: Message.ClickedDownload({ backupId: row.id, name: row.name }),
				},
				{
					id: 'rename',
					label: 'Rename',
					icon: EditIcon,
					onPick: Message.Asked({ kind: 'rename', backupIds: [row.id], name: row.name }),
				},
				{
					id: 'delete',
					label: 'Delete',
					icon: TrashIcon,
					danger: true,
					divided: true,
					onPick: Message.Asked({ kind: 'delete', backupIds: [row.id], name: '' }),
				},
			],
			view: (view) =>
				view.button(
					IconButton(h, { label: `More options for ${row.name}`, type: 'quiet' }).children(
						MoreHorizontalIcon(h).attr('aria-hidden', 'true'),
					),
				),
		})
	}
	const table = Table(h, {
		columns: [
			{ key: 'name', label: 'Name', enableSorting: true, cellClass: 'pr-4' },
			{
				key: 'created',
				label: 'Created',
				width: 'max(8rem, 20%)',
				enableSorting: true,
				defaultSortDirection: 'desc',
				cellClass: 'pr-4',
			},
			{ key: 'createdBy', label: 'Created by', width: 'max(10rem, 22%)', cellClass: 'pr-4' },
			{ key: 'actions', label: 'Actions', width: '10.5rem', align: 'right' },
		],
		data: rows,
		showSelection: true,
		selectedIds: model.selected.ids,
		selectionAnchorId: model.selected.anchor,
		onSelect: (ids, anchor) =>
			Message.Selected({ ids: ids.filter(isId), anchor: isId(anchor) ? anchor : null }),
		sortColumn: model.order.column,
		sortDirection: model.order.direction,
		onSort: (column, direction) =>
			Message.Sorted({ column: column === 'name' ? 'name' : 'created', direction }),
		tableMinWidth: '40rem',
		emptyState: [
			h.div
				.class('flex h-40 items-center justify-center text-secondary')
				.children('No backups match your search.'),
		],
		cells: {
			name: ({ row }) => [
				h.span.class('block truncate text-primary').attr('title', row.name).children(row.name),
			],
			created: ({ row }) => [created('created', row)],
			createdBy: ({ row }) => {
				const user = creator(row)
				return [
					user
						? h.span
								.class(
									'inline-flex min-w-0 max-w-full items-center gap-2 whitespace-nowrap text-primary',
								)
								.children(...person(`avatar:${row.id}`, user, '22px'))
						: row.automated
							? AutoBadge(h)
							: null,
				]
			},
			actions: ({ row }) => [
				h.div.class('flex items-center justify-end gap-1').children(
					Tooltip(h, {
						key: `restore:${row.id}`,
						text: blocked,
						trigger: Button(h, { disabled: blocked !== undefined })
							.class('!text-secondary [&>svg]:!text-secondary')
							.on('click', restore(row))
							.children(RefreshCwIcon(h).attr('aria-hidden', 'true'), 'Restore'),
					}),
					more('table', row),
				),
			],
		},
	})
	const narrow = (row: Backup) => {
		const user = creator(row)
		const selected = model.selected.ids.includes(row.id)
		return h.div
			.key(row.id)
			.class('card-surface flex min-w-0 flex-col gap-3 bg-surface-2 p-4')
			.children(
				h.div.class('flex min-w-0 items-center gap-3').children(
					Checkbox(h, {
						key: `select:${row.id}`,
						class: 'shrink-0',
						description: `Select ${row.name}`,
						value: selected,
						onInput: (value) =>
							Message.Selected({
								ids: value
									? [...model.selected.ids, row.id]
									: model.selected.ids.filter((id) => id !== row.id),
								anchor: null,
							}),
						children: [],
					}),
					h.div
						.class('flex min-w-0 flex-1 flex-col gap-1')
						.children(
							h.span
								.class('truncate font-medium text-primary')
								.attr('title', row.name)
								.children(row.name),
							h.div
								.class('flex min-w-0 items-center gap-1.5 text-sm text-secondary')
								.children(
									user
										? h.span
												.class('inline-flex min-w-0 items-center gap-1.5 text-primary')
												.children(...person(`narrow-avatar:${row.id}`, user, '18px'))
										: row.automated &&
												h.span.class('shrink-0 font-semibold text-blue').children('Auto'),
									(user !== undefined || row.automated) && BulletDivider(h).class('shrink-0'),
									created('narrow-created', row),
								),
						),
					h.div.class('flex shrink-0 items-center gap-1').children(
						Tooltip(h, {
							key: `narrow-restore:${row.id}`,
							text: blocked ?? 'Restore',
							trigger: IconButton(h, {
								label: 'Restore',
								circular: false,
								disabled: blocked !== undefined,
							})
								.class('[&>svg]:!text-secondary')
								.on('click', restore(row))
								.children(RefreshCwIcon(h).attr('aria-hidden', 'true')),
						}),
						more('narrow', row),
					),
				),
			)
	}
	return h.div
		.class('@container')
		.children(
			h.div.class('hidden @[44rem]:block').children(table),
			rows.length > 0
				? h.div.class('flex flex-col gap-3 @[44rem]:hidden').children(rows.map(narrow))
				: h.div
						.class(
							'card-surface flex h-40 items-center justify-center bg-transparent text-secondary @[44rem]:hidden',
						)
						.children('No backups match your search.'),
		)
}

const CancelButton = (h: Html.H<typeof Message.Type>) =>
	Button(h, { type: 'outlined' })
		.on('click', Message.ClosedDialog())
		.children(XIcon(h).attr('aria-hidden', 'true'), 'Cancel')

/** Asks for the name of a new backup, or a new name for one. */
const NameDialog = (
	h: Html.H<typeof Message.Type>,
	{
		model,
		kept,
		saving,
	}: {
		readonly model: Model
		readonly kept: ReadonlyArray<Backup>
		readonly saving: boolean
	},
) => {
	const { kind, open, backupIds } = model.dialog
	const renaming = kind === 'rename'
	const typed = model.name.trim()
	const taken =
		!saving &&
		kept.some(
			({ id, name }) =>
				!backupIds.includes(id) && name.trim().toLowerCase() === typed.toLowerCase(),
		)
	const current = kept.findIndex(({ id }) => backupIds.includes(id))
	const fallback = `Backup #${(renaming ? current : kept.length) + 1}`
	const submit = !renaming
		? Message.SubmittedBackup({ fallback })
		: typed === kept[current]?.name
			? Message.ClosedDialog()
			: Message.SubmittedRename({ fallback })
	const warning = h.div
		.class('flex items-center gap-1 pt-2 text-orange')
		.children(
			IssuesIcon(h).class('hidden sm:block').attr('aria-hidden', 'true'),
			h.span
				.class('text-sm')
				.children(
					"You already have a backup named '",
					h.span.class('font-semibold').children(typed),
					"'",
				),
		)
	return NewModal(h, {
		key: 'name-dialog',
		props: {
			open: open && (kind === 'create' || renaming),
			header: renaming ? 'Renaming backup' : 'Create backup',
			width: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.form
				.class('flex flex-col gap-2')
				.on('submit', taken || saving ? Message.UpdatedName({ name: model.name }) : submit)
				.children(
					h.label
						.attr('for', 'backup-name')
						.class('text-lg font-semibold text-contrast')
						.children('Name'),
					h.div.children(
						Input(h, {
							key: 'name',
							id: 'backup-name',
							value: model.name,
							placeholder: fallback,
							maxlength: 48,
							wrapperClass: 'w-full',
							inputAttrs: { autofocus: '' },
							onInput: (value) => Message.UpdatedName({ name: String(value ?? '') }),
						}),
						renaming
							? taken && warning
							: Collapsible(h, {
									key: 'taken',
									props: {
										collapsed: !taken,
										fade: true,
										durationMs: taken ? 300 : 200,
										unmountFolded: true,
										class: 'pt-2',
									},
									slots: { body: warning },
								}),
					),
				),
			actions: h.div.class('flex justify-end gap-2').children(
				CancelButton(h),
				Button(h, { type: 'colored', color: 'brand', disabled: taken || saving })
					.on('click', submit)
					.children(
						(!renaming ? PlusIcon : saving ? SpinnerIcon : SaveIcon)(h).attr('aria-hidden', 'true'),
						!renaming ? 'Create backup' : saving ? 'Renaming...' : 'Save changes',
					),
			),
		},
	})
}

/** Asks before a restore or a delete: both lose something for good. */
const WarningDialog = (
	h: Html.H<typeof Message.Type>,
	{
		model: { dialog },
		kept,
		running,
		sending,
		formatDate,
	}: {
		readonly model: Model
		readonly kept: ReadonlyArray<Backup>
		readonly running: boolean
		/** The restore was asked for and the Core has not answered yet. */
		readonly sending: boolean
		readonly formatDate: (date: Date) => string
	},
) => {
	const restoring = dialog.kind === 'restore'
	const backups = kept.filter(({ id }) => dialog.backupIds.includes(id))
	const count = dialog.backupIds.length
	return NewModal(h, {
		key: 'warning-dialog',
		props: {
			open: dialog.open && (restoring || dialog.kind === 'delete'),
			header: restoring ? 'Restore backup' : count === 1 ? 'Delete backup' : 'Delete backups',
			width: '500px',
			hasActions: true,
			fade: 'danger',
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-6').children(
				restoring
					? Admonition(h, {
							type: 'critical',
							...(running
								? {
										header: 'Server is running',
										body: 'Stop the server before restoring a backup.',
									}
								: {
										header: 'Your server files will be replaced',
										body: 'Restoring your server will replace the current world and server files. Any changes made since that backup will be permanently lost.',
									}),
						}).class('shadow-none')
					: Admonition(h, {
							type: 'critical',
							header: 'Deletion warning',
							body: `Once deleted, ${count === 1 ? 'this backup' : 'these backups'} cannot be recovered. Deletion is permanent.`,
						}).class('shadow-none'),
				BackupPreviewList(h, {
					label: count === 1 ? 'Backup' : `Backups (${count})`,
					backups,
					formatDate,
				}),
			),
			actions: h.div.class('flex justify-end gap-2').children(
				CancelButton(h),
				Button(h, { type: 'colored', color: 'red', disabled: restoring && (running || sending) })
					.on('click', restoring ? Message.ConfirmedRestore() : Message.ConfirmedDelete())
					.children(
						(!restoring ? TrashIcon : sending ? SpinnerIcon : RotateCounterClockwiseIcon)(h).attr(
							'aria-hidden',
							'true',
						),
						!restoring ? `Delete ${many(count)}` : sending ? 'Restoring...' : 'Restore backup',
					),
			),
		},
	})
}

/** A server's backups, live: make, find, download and rename them, restore one, or delete some. */
export const Backups = Html.component({
	name: 'Backups',
	props: Schema.Struct({
		...target,
		/** The server's name, which its download gets. */
		name: Schema.String,
		running: Schema.Boolean,
		installing: Schema.Boolean,
	}),
	model: Schema.Struct({
		search: Schema.String,
		order: Schema.Struct({ column: SortColumn, direction: SortDirection }),
		selected: Schema.Struct({
			ids: Schema.Array(Schema.String),
			anchor: Schema.NullOr(Schema.String),
		}),
		menu: Schema.NullOr(Schema.String),
		dialog: Dialog,
		name: Schema.String,
	}),
	restore: (model) => ({ ...model, menu: null, dialog: { ...model.dialog, open: false } }),
	reads: { intl: I18n },
	message: Message,
	queries: {
		backups: {
			query: ServerBackups,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
	},
})
	.make({
		init: () => ({
			search: '',
			order: DEFAULT_ORDER,
			selected: { ids: [], anchor: null },
			menu: null,
			dialog: { open: false, kind: 'create', backupIds: [] },
			name: '',
		}),
		update: {
			UpdatedSearch: ($, { search }) => $.evolve({ search }),
			Sorted: ($, order) =>
				$.evolve({ order: { column: order.column, direction: order.direction } }),
			Selected: ($, { ids, anchor }) => $.evolve({ selected: { ids, anchor } }),
			ToggledMenu: ($, { menu, open }) => $.evolve({ menu: open ? menu : null }),
			Asked: ($, { kind, backupIds, name }) =>
				$.evolve({ dialog: { open: true, kind, backupIds }, name, menu: null }),
			ClosedDialog: ($) => $.evolve({ dialog: { ...$.model.dialog, open: false } }),
			UpdatedName: ($, { name }) => $.evolve({ name }),
			SubmittedBackup: ($, { fallback }) =>
				$.run(
					CreateServerBackup.make({
						coreId: $.props.coreId,
						serverId: $.props.serverId,
						name: $.model.name.trim() || fallback,
					}),
				),
			SubmittedRename: ($, { fallback }) =>
				$.run(
					...$.model.dialog.backupIds.map((backupId) =>
						RenameServerBackup.make({
							coreId: $.props.coreId,
							serverId: $.props.serverId,
							backupId,
							name: $.model.name.trim() || fallback,
						}),
					),
				),
			ConfirmedRestore: ($) =>
				$.run(
					...$.model.dialog.backupIds.map((backupId) =>
						RestoreServerBackup.make({
							coreId: $.props.coreId,
							serverId: $.props.serverId,
							backupId,
						}),
					),
				),
			ConfirmedDelete: ($) =>
				$.evolve({ dialog: { ...$.model.dialog, open: false } }).run(
					DeleteServerBackups.make({
						coreId: $.props.coreId,
						serverId: $.props.serverId,
						backupIds: $.model.dialog.backupIds,
					}),
				),
			ClickedRetry: ($) =>
				$.run(ReloadBackups.make({ coreId: $.props.coreId, serverId: $.props.serverId })),
			ClickedDownloadWorld: ($) =>
				$.run(
					DownloadFromCore.make({
						coreId: $.props.coreId,
						file: { _tag: 'World', serverId: $.props.serverId },
						name: $.props.name,
						extension: 'zip',
					}).pipe(Command.map((transfer) => Message.Downloaded({ transfer }))),
				),
			ClickedDownload: ($, { backupId, name }) =>
				$.run(
					DownloadFromCore.make({
						coreId: $.props.coreId,
						file: { _tag: 'Backup', serverId: $.props.serverId, backupId },
						name,
						extension: 'zip',
					}).pipe(Command.map((transfer) => Message.Downloaded({ transfer }))),
				),
			Downloaded: ($, { transfer }) =>
				transfer._tag === 'Failed'
					? $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: 'Download failed',
									text: transfer.message,
									type: 'error',
								},
							}),
						)
					: $.model,
			Reloaded: ($) => $.model,
			// The dialog may be another one by now: it can be closed before the Core answers.
			Finished: ($, { kind }) =>
				$.model.dialog.kind === kind
					? $.evolve({ dialog: { ...$.model.dialog, open: false } })
					: $.model,
			Failed: ($, { kind, title, message }) =>
				$.evolve(
					kind === 'rename' && $.model.dialog.kind === 'rename'
						? { dialog: { ...$.model.dialog, open: false } }
						: {},
				).send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h, model) =>
			ReadyTransition(h, {
				key: 'ready',
				pending: AsyncResult.isInitial(h.queries.backups),
				// A Core that drops keeps its last list, as the page does.
				content: h.div.children(
					Option.match(AsyncResult.value(h.queries.backups), {
						onNone: () =>
							AsyncResult.isFailure(h.queries.backups) &&
							h.div.class('flex w-full justify-center p-4').children(
								ErrorInformationCard(h, {
									icon: IssuesIcon,
									title: 'Failed to load backups',
									description: "We couldn't load your server's backups.",
									error: {
										label: h.reads.intl.formatMessage(commonMessages.errorLabel),
										message: causeMessage(h.queries.backups.cause),
									},
									action: Button(h, { type: 'colored', color: 'brand', size: 'xl' })
										.on('click', Message.ClickedRetry())
										.children(h.reads.intl.formatMessage(commonMessages.retryButton)),
								}),
							),
						onSome: (value) => {
							const { intl } = h.reads
							const kept = value.backups.filter(({ status }) => status === 'done')
							const term = model.search.trim().toLowerCase()
							const order = model.order.direction === 'asc' ? 1 : -1
							const rows = kept
								.filter((backup) => backup.name.toLowerCase().includes(term))
								.toSorted(
									(a, b) =>
										order *
										(model.order.column === 'name'
											? a.name.localeCompare(b.name, undefined, {
													numeric: true,
													sensitivity: 'base',
												})
											: DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt)),
								)
							const selected = kept.filter(({ id }) => model.selected.ids.includes(id))
							const full =
								value.manualCount >= value.options.splitManual
									? value.options.splitManual === 1
										? 'All 1 manual backup slot is in use'
										: `All ${value.options.splitManual} manual backup slots are in use`
									: undefined
							const { running, installing } = h.props
							const operations = value.activeOperations
							const started = (type: OperationType) =>
								operations.some(
									({ operationType, startedAt }) => operationType === type && startedAt !== null,
								)
							const busy = installing
								? 'Server is installing'
								: started('create')
									? 'Backup creation in progress'
									: started('restore')
										? 'Backup restore in progress'
										: undefined
							const cannotCreate =
								full ??
								busy ??
								(operations.some(({ operationType }) => operationType === 'create')
									? 'A backup is already queued or in progress'
									: undefined)
							const blocked = running
								? 'Stop your server before restoring a backup'
								: (busy ??
									(operations.length > 0
										? 'A backup operation is already queued or in progress'
										: undefined))
							const deleting = h.isRunning(DeleteServerBackups)
							const countLabel = `${selected.length} ${selected.length === 1 ? 'backup' : 'backups'} selected`
							const brand = { type: 'colored', color: 'brand', size: 'lg' } as const
							return h.div.class('flex flex-col gap-6').children(
								BackupSlots(h, value),
								h.section.class('flex flex-col gap-4').children(
									h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Backup history'),
									h.div.class('flex flex-col gap-2 md:flex-row').children(
										Input(h, {
											key: 'search',
											value: model.search,
											icon: SearchIcon,
											type: 'search',
											size: 'medium',
											wrapperClass: 'min-w-0 md:flex-1',
											placeholder: `Search ${kept.length} ${kept.length === 1 ? 'backup' : 'backups'}...`,
											inputAttrs: { 'aria-label': 'Search backups' },
											clearable: true,
											onInput: (search) => Message.UpdatedSearch({ search: String(search ?? '') }),
											onClear: Message.UpdatedSearch({ search: '' }),
										}),
										Tooltip(h, {
											key: 'cannot-create',
											text: cannotCreate,
											trigger: h.a
												.attr('tabindex', cannotCreate === undefined ? undefined : '0')
												.class('flex shrink-0')
												.children(
													SplitButton(h, {
														key: 'create',
														...brand,
														primary: Button(h, { ...brand, disabled: cannotCreate !== undefined })
															.class('flex-1')
															.on(
																'click',
																Message.Asked({ kind: 'create', backupIds: [], name: '' }),
															)
															.children(PlusIcon(h).attr('aria-hidden', 'true'), 'Create backup'),
														menuLabel: 'More backup options',
														open: model.menu === 'create',
														onOpenChange: (open) => Message.ToggledMenu({ menu: 'create', open }),
														options: [
															{
																id: 'download-files',
																label: intl.formatMessage(commonMessages.downloadFilesButton),
																icon: DownloadIcon,
																disabled: h.isRunning(DownloadFromCore),
																onPick: Message.ClickedDownloadWorld(),
															},
														],
													}),
												),
										}),
									),
									kept.length === 0
										? EmptyState(h, {
												icon: DatabaseBackupIcon,
												heading: 'No backups yet',
												description: 'Create your first backup',
											})
										: History(h, { intl, rows, model, blocked }),
								),
								selected.length > 0 &&
									FloatingActionBar(h, {
										intl,
										label: countLabel,
										count: selected.length,
										countLabel,
										clearDisabled: deleting,
										hideWhenModalOpen: false,
										onClear: Message.Selected({ ids: [], anchor: null }),
										actions: [
											FloatingActionBarButton(h, {
												label: 'Delete',
												icon: TrashIcon,
												color: 'red',
												interaction: 'filled',
												loading: deleting,
											})
												.class('ml-auto')
												.on(
													'click',
													Message.Asked({
														kind: 'delete',
														backupIds: selected.map(({ id }) => id),
														name: '',
													}),
												),
										],
									}),
								NameDialog(h, {
									model,
									kept,
									saving: h.isRunning(
										model.dialog.kind === 'rename' ? RenameServerBackup : CreateServerBackup,
									),
								}),
								WarningDialog(h, {
									model,
									kept,
									running,
									sending: h.isRunning(RestoreServerBackup),
									formatDate: useFormatDateTime(intl, LONG_DATE),
								}),
							)
						},
					}),
				),
			}),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerBackups.layer,
				CreateServerBackup.layer,
				RenameServerBackup.layer,
				RestoreServerBackup.layer,
				DeleteServerBackups.layer,
				ReloadBackups.layer,
				DownloadFromCore.layer,
			),
		),
	)
