import type { ActiveOperation, Backup, BackupOperation } from '@amberite/contracts/core'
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
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { Table } from '@amberite/ui/components/base/Table'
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
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DownloadFromCore, Transfer } from '../files.ts'
import { answer } from '../servers.ts'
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
	ToggledMenu: { backupId: Schema.String, open: Schema.Boolean },
	Asked: { kind: Dialog.fields.kind, backupIds: Schema.Array(Schema.String), name: Schema.String },
	ClosedDialog: {},
	UpdatedName: { name: Schema.String },
	/** The name to use when none is typed. */
	SubmittedBackup: { fallback: Schema.String },
	SubmittedRename: { fallback: Schema.String },
	ConfirmedRestore: {},
	ConfirmedDelete: {},
	ClickedStep: { step: Schema.suspend(() => Step) },
	ClickedDownload: { backupId: Schema.String, name: Schema.String },
	Downloaded: { transfer: Transfer },
	Succeeded: {},
	Failed: { title: Schema.String, message: Schema.String },
})

const target = { coreId: Schema.String, serverId: Schema.String }

const match = (title: string) =>
	answer(
		() => Message.Succeeded(),
		(message) => Message.Failed({ title, message }),
	)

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
					).pipe(match('Could not back up the server')),
		),
	)
}

export class RenameServerBackup extends Command.Service<RenameServerBackup>()(
	'servers/RenameBackup',
	{
		args: { ...target, backupId: Schema.String, name: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, ...args }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.RenameBackup(args)),
					).pipe(match('Could not rename the backup')),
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
				).pipe(Effect.provideService(Backend, backend), match('Could not restore the backup'))
		}),
	)
}

export class DeleteServerBackups extends Command.Service<DeleteServerBackups>()(
	'servers/DeleteBackups',
	{ args: { ...target, backupIds: Schema.Array(Schema.String) }, success: Message },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, serverId, backupIds }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const core = yield* cores.client(coreId)
						return yield* core.DeleteBackups({ serverId, backupIds }, yield* dangerous(coreId))
					}),
				).pipe(
					Effect.provideService(Backend, backend),
					match(
						backupIds.length === 1
							? 'Could not delete the backup'
							: `Could not delete ${backupIds.length} backups`,
					),
				)
		}),
	)
}

/** Retry a failed backup, dismiss an operation that failed, or drop a queued one. */
const Step = Schema.Union([
	Schema.TaggedStruct('Retry', { backupId: Schema.String }),
	Schema.TaggedStruct('Dismiss', { operationId: Schema.Int }),
	Schema.TaggedStruct('Cancel', { operationId: Schema.Int }),
])

export class StepServerBackup extends Command.Service<StepServerBackup>()('servers/StepBackup', {
	args: { ...target, step: Step },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, step }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							step._tag === 'Retry'
								? core.RetryBackup({ serverId, backupId: step.backupId })
								: step._tag === 'Dismiss'
									? core.AckOperation({ serverId, operationId: step.operationId })
									: core.CancelOperation({ serverId, operationId: step.operationId }),
						),
					).pipe(
						match(
							step._tag === 'Retry'
								? 'Could not retry the backup'
								: step._tag === 'Cancel'
									? 'Could not cancel'
									: 'Could not dismiss that',
						),
					),
		),
	)
}

const doing = (type: ActiveOperation['operationType']) =>
	type === 'create' ? 'Backing up' : 'Restoring'

/** What failed and nobody dismissed yet, newest first. */
const failures = (backups: ReadonlyArray<Backup>) =>
	backups.flatMap((backup) =>
		backup.history
			.filter(
				(operation: BackupOperation) => operation.shouldPrompt && operation.state === 'failed',
			)
			.map((operation) => ({ backup, operation })),
	)

const size = (bytes: number | null) =>
	bytes === null ? '' : `${(bytes / 1024 ** 2).toFixed(bytes < 1024 ** 3 ? 0 : 1)} MB`

/** Who asked for the backup, when a person did. */
const creator = (backup: Backup) =>
	backup.history.find((operation) => operation.operationType === 'create' && operation.user)?.user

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
		running,
	}: {
		readonly intl: VIntl
		readonly rows: ReadonlyArray<Backup>
		readonly model: Model
		readonly running: boolean
	},
) => {
	const ago = useRelativeTime(intl)
	const formatDate = useFormatDateTime(intl, LONG_DATE)
	const isId = Schema.is(Schema.String)
	return Table(h, {
		columns: [
			{ key: 'name', label: 'Name', enableSorting: true, cellClass: 'pr-4' },
			{ key: 'size', label: 'Size', width: '6.5rem', cellClass: 'pr-4' },
			{
				key: 'created',
				label: 'Created',
				width: '18%',
				enableSorting: true,
				defaultSortDirection: 'desc',
				cellClass: 'pr-4',
			},
			{ key: 'createdBy', label: 'Created by', width: '20%', cellClass: 'pr-4' },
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
			size: ({ row }) => [
				row.status === 'error'
					? h.span.class('font-semibold text-red').children('Failed')
					: h.span.class('whitespace-nowrap tabular-nums').children(size(row.size)),
			],
			created: ({ row }) => {
				const date = DateTime.toDateUtc(row.createdAt)
				return [
					h.span.class('whitespace-nowrap').attr('title', formatDate(date)).children(ago(date)),
				]
			},
			createdBy: ({ row }) => {
				const user = creator(row)
				return [
					user
						? h.span
								.class(
									'inline-flex min-w-0 max-w-full items-center gap-2 whitespace-nowrap text-primary',
								)
								.children(
									Avatar(h, {
										key: `avatar:${row.id}`,
										props: {
											src: user.avatarUrl,
											alt: `${user.username}'s avatar`,
											tintBy: user.username,
											size: '22px',
											circle: true,
											noShadow: true,
										},
									}),
									h.span.class('min-w-0 truncate font-medium').children(user.username),
								)
						: row.automated
							? h.span
									.class(
										'inline-flex h-7 items-center rounded-full border border-solid border-blue bg-highlight-blue px-2.5 text-sm font-semibold text-blue',
									)
									.children('Auto')
							: null,
				]
			},
			actions: ({ row }) => [
				h.div.class('flex items-center justify-end gap-1').children(
					row.status === 'error'
						? Button(h, {})
								.on('click', Message.ClickedStep({ step: { _tag: 'Retry', backupId: row.id } }))
								.children('Retry')
						: Button(h, { disabled: running })
								.class('!text-secondary [&>svg]:!text-secondary')
								.attr('title', running ? 'Stop your server before restoring a backup' : undefined)
								.on('click', Message.Asked({ kind: 'restore', backupIds: [row.id], name: '' }))
								.children(RefreshCwIcon(h).attr('aria-hidden', 'true'), 'Restore'),
					ActionMenu(h, {
						key: `menu:${row.id}`,
						label: `More options for ${row.name}`,
						open: model.menu === row.id,
						onOpenChange: (open) => Message.ToggledMenu({ backupId: row.id, open }),
						options: [
							{
								id: 'download',
								label: 'Download',
								icon: DownloadIcon,
								disabled: row.status !== 'done' || h.isRunning(DownloadFromCore),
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
						view: (menu) =>
							menu.button(
								IconButton(h, { label: `More options for ${row.name}`, type: 'quiet' }).children(
									MoreHorizontalIcon(h).attr('aria-hidden', 'true'),
								),
							),
					}),
				),
			],
		},
	})
}

const CancelButton = (h: Html.H<typeof Message.Type>) =>
	Button(h, { type: 'outlined' })
		.on('click', Message.ClosedDialog())
		.children(XIcon(h).attr('aria-hidden', 'true'), 'Cancel')

/** Asks for the name of a new backup, or a new name for one. */
const NameDialog = (
	h: Html.H<typeof Message.Type>,
	{ model, kept }: { readonly model: Model; readonly kept: ReadonlyArray<Backup> },
) => {
	const { kind, open, backupIds } = model.dialog
	const renaming = kind === 'rename'
	const typed = model.name.trim()
	const taken = kept.some(
		({ id, name }) => !backupIds.includes(id) && name.trim().toLowerCase() === typed.toLowerCase(),
	)
	const current = kept.findIndex(({ id }) => backupIds.includes(id))
	const fallback = `Backup #${renaming ? kept.length - current : kept.length + 1}`
	const submit = renaming
		? Message.SubmittedRename({ fallback })
		: Message.SubmittedBackup({ fallback })
	return NewModal(h, {
		key: 'name-dialog',
		props: {
			open: open && (kind === 'create' || renaming),
			header: renaming ? 'Renaming backup' : 'Create backup',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.form
				.class('flex flex-col gap-2')
				.on('submit', taken ? Message.UpdatedName({ name: model.name }) : submit)
				.children(
					h.label
						.attr('for', 'backup-name')
						.class('text-lg font-semibold text-contrast')
						.children('Name'),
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
					taken &&
						h.div
							.class('flex items-center gap-1 text-orange')
							.children(
								IssuesIcon(h).attr('aria-hidden', 'true'),
								h.span
									.class('text-sm')
									.children(
										"You already have a backup named '",
										h.span.class('font-semibold').children(typed),
										"'",
									),
							),
				),
			actions: h.div.class('flex justify-end gap-2').children(
				CancelButton(h),
				Button(h, { type: 'colored', color: 'brand', disabled: taken })
					.on('click', submit)
					.children(
						(renaming ? SaveIcon : PlusIcon)(h).attr('aria-hidden', 'true'),
						renaming ? 'Save changes' : 'Create backup',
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
		formatDate,
	}: {
		readonly model: Model
		readonly kept: ReadonlyArray<Backup>
		readonly running: boolean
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
			maxWidth: '500px',
			hasActions: true,
			fade: 'danger',
		},
		onEmit: { Hide: () => Message.ClosedDialog(), AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-6').children(
				restoring
					? Admonition(h, {
							type: 'critical',
							header: 'Your server files will be replaced',
							body: 'Restoring your server will replace the current world and server files. Any changes made since that backup will be permanently lost.',
						})
					: Admonition(h, {
							type: 'critical',
							header: 'Deletion warning',
							body: `Once deleted, ${count === 1 ? 'this backup' : 'these backups'} cannot be recovered. Deletion is permanent.`,
						}),
				h.div.class('flex min-w-0 flex-col gap-2').children(
					h.span
						.class('font-semibold text-contrast')
						.children(count === 1 ? 'Backup' : `Backups (${count})`),
					ScrollFade(h, {
						key: 'backups',
						maxHeight: '240px',
						size: '0.5rem',
						content: h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
							backups.map((backup) =>
								h.li
									.key(backup.id)
									.class('flex items-center gap-3 rounded-2xl bg-surface-2 p-3')
									.children(
										h.div
											.class(
												'flex size-10 shrink-0 items-center justify-center rounded-xl border border-solid border-surface-5 bg-surface-4',
											)
											.children(
												DatabaseBackupIcon(h)
													.class('size-6 text-secondary')
													.attr('aria-hidden', 'true'),
											),
										h.div
											.class('flex min-w-0 flex-col')
											.children(
												h.span.class('truncate font-semibold text-contrast').children(backup.name),
												h.span
													.class('text-sm text-secondary')
													.children(formatDate(DateTime.toDateUtc(backup.createdAt))),
											),
									),
							),
						),
					}),
				),
			),
			actions: h.div.class('flex justify-end gap-2').children(
				CancelButton(h),
				Button(h, { type: 'colored', color: 'red', disabled: restoring && running })
					.on('click', restoring ? Message.ConfirmedRestore() : Message.ConfirmedDelete())
					.children(
						(restoring ? RotateCounterClockwiseIcon : TrashIcon)(h).attr('aria-hidden', 'true'),
						restoring ? 'Restore backup' : `Delete ${many(count)}`,
					),
			),
		},
	})
}

/** A server's backups, live: make, find, download and rename them, restore one, or delete some. */
export const Backups = Html.component({
	name: 'Backups',
	props: Schema.Struct({ ...target, running: Schema.Boolean }),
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
			ToggledMenu: ($, { backupId, open }) => $.evolve({ menu: open ? backupId : null }),
			Asked: ($, { kind, backupIds, name }) =>
				$.evolve({ dialog: { open: true, kind, backupIds }, name, menu: null }),
			ClosedDialog: ($) => $.evolve({ dialog: { ...$.model.dialog, open: false } }),
			UpdatedName: ($, { name }) => $.evolve({ name }),
			SubmittedBackup: ($, { fallback }) =>
				$.evolve({ dialog: { ...$.model.dialog, open: false } }).run(
					CreateServerBackup.make({
						coreId: $.props.coreId,
						serverId: $.props.serverId,
						name: $.model.name.trim() || fallback,
					}),
				),
			SubmittedRename: ($, { fallback }) =>
				$.evolve({ dialog: { ...$.model.dialog, open: false } }).run(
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
				$.evolve({ dialog: { ...$.model.dialog, open: false } }).run(
					...$.model.dialog.backupIds.map((backupId) =>
						RestoreServerBackup.make({
							coreId: $.props.coreId,
							serverId: $.props.serverId,
							backupId,
						}),
					),
				),
			ConfirmedDelete: ($) =>
				$.evolve({
					dialog: { ...$.model.dialog, open: false },
					selected: { ids: [], anchor: null },
				}).run(
					DeleteServerBackups.make({
						coreId: $.props.coreId,
						serverId: $.props.serverId,
						backupIds: $.model.dialog.backupIds,
					}),
				),
			ClickedStep: ($, { step }) =>
				$.run(StepServerBackup.make({ coreId: $.props.coreId, serverId: $.props.serverId, step })),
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
									title: 'Could not download the backup',
									text: transfer.message,
									type: 'error',
								},
							}),
						)
					: $.model,
			Succeeded: ($) => $.model,
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h, model) =>
			h.div.children(
				AsyncResult.match(h.queries.backups, {
					onInitial: () => null,
					onFailure: () =>
						EmptyState(h, {
							type: 'no-connection',
							heading: "Can't reach this server's backups",
							description: 'Check that your Core is running, then try again.',
						}),
					onSuccess: ({ value }) => {
						const { intl } = h.reads
						const names = new Map(value.backups.map((backup) => [backup.id, backup.name]))
						const kept = value.backups.filter(
							({ status }) => status === 'done' || status === 'error',
						)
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
						return h.div.class('flex flex-col gap-6').children(
							h.div.class('backup-operations flex flex-col gap-4 empty:hidden').children(
								value.activeOperations.map((operation) =>
									Admonition(h, {
										type: 'info',
										header: `${doing(operation.operationType)} ${names.get(operation.backupId) ?? 'a backup'}`,
										body:
											operation.startedAt === null
												? 'Queued'
												: `${Math.round((operation.progress ?? 0) * 100)}%`,
										progress: operation.progress ?? undefined,
										...(operation.startedAt === null && {
											actions: [
												Button(h, {})
													.on(
														'click',
														Message.ClickedStep({
															step: { _tag: 'Cancel', operationId: operation.operationId },
														}),
													)
													.children('Cancel'),
											],
										}),
									}).key(`operation-${operation.operationId}`),
								),
								failures(value.backups).map(({ backup, operation }) =>
									Admonition(h, {
										type: 'critical',
										header:
											operation.operationType === 'create'
												? `Backing up ${backup.name} failed`
												: `Restoring ${backup.name} failed`,
										body: operation.error ?? '',
										dismissible: true,
										onDismiss: Message.ClickedStep({
											step: { _tag: 'Dismiss', operationId: operation.operationId },
										}),
									}).key(`failed-${operation.operationId}`),
								),
							),
							BackupSlots(h, value),
							h.section.class('flex flex-col gap-4').children(
								h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Backup history'),
								h.div.class('flex gap-2').children(
									Input(h, {
										key: 'search',
										value: model.search,
										icon: SearchIcon,
										type: 'search',
										size: 'medium',
										wrapperClass: 'min-w-0 flex-1',
										placeholder: `Search ${kept.length} ${kept.length === 1 ? 'backup' : 'backups'}...`,
										inputAttrs: { 'aria-label': 'Search backups' },
										clearable: true,
										onInput: (search) => Message.UpdatedSearch({ search: String(search ?? '') }),
										onClear: Message.UpdatedSearch({ search: '' }),
									}),
									Button(h, {
										type: 'colored',
										color: 'brand',
										size: 'lg',
										disabled: full !== undefined,
										loading: h.isRunning(CreateServerBackup),
									})
										.class('shrink-0')
										.attr('title', full)
										.on('click', Message.Asked({ kind: 'create', backupIds: [], name: '' }))
										.children(PlusIcon(h).attr('aria-hidden', 'true'), 'Create backup'),
								),
								kept.length === 0
									? EmptyState(h, {
											icon: DatabaseBackupIcon,
											heading: 'No backups yet',
											description: 'Create your first backup',
										})
									: History(h, { intl, rows, model, running: h.props.running }),
							),
							selected.length > 0 &&
								FloatingActionBar(h, {
									intl,
									label: 'Selected backups',
									count: selected.length,
									countLabel: `${selected.length} ${selected.length === 1 ? 'backup' : 'backups'} selected`,
									onClear: Message.Selected({ ids: [], anchor: null }),
									actions: [
										FloatingActionBarButton(h, {
											label: 'Delete',
											icon: TrashIcon,
											color: 'red',
											interaction: 'filled',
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
							NameDialog(h, { model, kept }),
							WarningDialog(h, {
								model,
								kept,
								running: h.props.running,
								formatDate: useFormatDateTime(intl, LONG_DATE),
							}),
						)
					},
				}),
			),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerBackups.layer,
				CreateServerBackup.layer,
				RenameServerBackup.layer,
				RestoreServerBackup.layer,
				DeleteServerBackups.layer,
				StepServerBackup.layer,
				DownloadFromCore.layer,
			),
		),
	)
