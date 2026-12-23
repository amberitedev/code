import { Desktop } from '@amberite/client-runtime/desktop'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import {
	Screenshot,
	ScreenshotActionFailed,
	ScreenshotGroup,
	ScreenshotKey,
} from '@amberite/contracts/desktop'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import {
	ImageViewerEditor,
	type ImageViewerItem,
} from '@amberite/ui/components/image-viewer-editor/ImageViewerEditor'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowUpDownIcon from '@modrinth/assets/icons/arrow-up-down.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import FileArchiveIcon from '@modrinth/assets/icons/file-archive.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import LayoutGridIcon from '@modrinth/assets/icons/layout-grid.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import MoveIcon from '@modrinth/assets/icons/move.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Dialog, FileUrls, Opener } from '@rsfx/platform-tauri'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import {
	ScreenshotGroupBy,
	type ScreenshotSection,
	screenshotSections,
	ScreenshotSort,
	type SectionTitle,
} from '../screenshots.ts'

const messages = defineMessages({
	heading: { id: 'app.screenshots.heading', defaultMessage: 'Screenshots' },
	emptyHeading: { id: 'app.screenshots.empty-heading', defaultMessage: 'No screenshots yet' },
	emptyDescription: {
		id: 'app.screenshots.empty-description',
		defaultMessage: 'Screenshots you take in-game will appear here.',
	},
	noResultsHeading: {
		id: 'app.screenshots.no-results-heading',
		defaultMessage: 'No matching screenshots',
	},
	noResultsDescription: {
		id: 'app.screenshots.no-results-description',
		defaultMessage: 'Try a different search or filter.',
	},
	search: { id: 'app.screenshots.search', defaultMessage: 'Search screenshots' },
	sortBy: { id: 'app.screenshots.sort-by', defaultMessage: 'Sort by' },
	groupBy: { id: 'app.screenshots.group-by', defaultMessage: 'Group by' },
	newest: { id: 'app.screenshots.sort.newest', defaultMessage: 'Newest' },
	oldest: { id: 'app.screenshots.sort.oldest', defaultMessage: 'Oldest' },
	name: { id: 'app.screenshots.sort.name', defaultMessage: 'Name' },
	instance: { id: 'app.screenshots.group.instance', defaultMessage: 'Instance' },
	date: { id: 'app.screenshots.group.date', defaultMessage: 'Date' },
	none: { id: 'app.screenshots.group.none', defaultMessage: 'No grouping' },
	today: { id: 'app.screenshots.group.today', defaultMessage: 'Today' },
	yesterday: { id: 'app.screenshots.group.yesterday', defaultMessage: 'Yesterday' },
	thisWeek: { id: 'app.screenshots.group.this-week', defaultMessage: 'This week' },
	thisMonth: { id: 'app.screenshots.group.this-month', defaultMessage: 'This month' },
	all: { id: 'app.screenshots.group.all', defaultMessage: 'All screenshots' },
	showInFolder: { id: 'app.screenshots.show-in-folder', defaultMessage: 'Show in folder' },
	copy: { id: 'app.screenshots.copy', defaultMessage: 'Copy image' },
	copied: { id: 'app.screenshots.copied', defaultMessage: 'Copied' },
	instanceAndDate: {
		id: 'app.screenshots.preview.instance-and-date',
		defaultMessage: '{instance} · {date}',
	},
	goToInstance: { id: 'app.screenshots.go-to-instance', defaultMessage: 'Go to instance' },
	deleteTitle: { id: 'app.screenshots.delete-title', defaultMessage: 'Delete screenshot' },
	deleteDescription: {
		id: 'app.screenshots.delete-description',
		defaultMessage: 'Permanently delete {name}? This action cannot be undone.',
	},
	open: { id: 'app.screenshots.open', defaultMessage: 'Open {name}' },
	custom: { id: 'app.screenshots.group.custom', defaultMessage: 'Custom group' },
	ungrouped: { id: 'app.screenshots.group.ungrouped', defaultMessage: 'Ungrouped' },
	newGroup: { id: 'app.screenshots.group.new', defaultMessage: 'New group' },
	renameGroup: { id: 'app.screenshots.group.edit', defaultMessage: 'Edit group name' },
	groupName: { id: 'app.screenshots.group.name', defaultMessage: 'Group name' },
	save: { id: 'app.screenshots.group.save', defaultMessage: 'Save' },
	deleteGroup: { id: 'app.screenshots.group.delete', defaultMessage: 'Delete group' },
	deleteGroupDescription: {
		id: 'app.screenshots.group.delete-description',
		defaultMessage: 'Screenshots in this group will become ungrouped.',
	},
	select: { id: 'app.screenshots.select', defaultMessage: 'Select {name}' },
	selectionAriaLabel: {
		id: 'app.screenshots.selection.aria-label',
		defaultMessage: 'Selected screenshots',
	},
	selectedCount: {
		id: 'app.screenshots.selection.selected-count',
		defaultMessage: '{count} selected',
	},
	clear: { id: 'app.screenshots.selection.clear', defaultMessage: 'Clear' },
	addToGroup: { id: 'app.screenshots.selection.add-to-group', defaultMessage: 'Add to group' },
	removeFromGroup: {
		id: 'app.screenshots.selection.remove-from-group',
		defaultMessage: 'Remove from group',
	},
	moveTo: { id: 'app.screenshots.selection.move-to', defaultMessage: 'Move to' },
	exportZip: { id: 'app.screenshots.selection.export-zip', defaultMessage: 'Export ZIP' },
	zipArchive: { id: 'app.screenshots.selection.zip-archive', defaultMessage: 'ZIP archive' },
	exportFilename: {
		id: 'app.screenshots.selection.export-filename',
		defaultMessage: '{name} screenshots.zip',
	},
	exported: { id: 'app.screenshots.selection.exported', defaultMessage: 'Screenshots exported' },
	bulkDeleteTitle: {
		id: 'app.screenshots.selection.delete-title',
		defaultMessage: 'Delete selected screenshots',
	},
	bulkDeleteDescription: {
		id: 'app.screenshots.selection.delete-description',
		defaultMessage:
			'Delete {count, plural, one {# screenshot} other {# screenshots}}? This action cannot be undone.',
	},
})

const sortLabels = { newest: messages.newest, oldest: messages.oldest, name: messages.name }
const groupByLabels = {
	group: messages.custom,
	instance: messages.instance,
	date: messages.date,
	none: messages.none,
}

/** Every instance's screenshots, each with the URL that shows its file, after each change. */
class ShownScreenshots extends Query.StreamService<ShownScreenshots>()('playing/Screenshots', {
	success: Schema.Array(Schema.Struct({ ...Screenshot.fields, url: Schema.String })),
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const urls = yield* FileUrls.FileUrls
			return () =>
				desktop.WatchScreenshots().pipe(
					Stream.map((screenshots) =>
						screenshots.map((screenshot) => ({ ...screenshot, url: urls.url(screenshot.path) })),
					),
					Stream.tapError((error) => Effect.logWarning('Lost the screenshots', error)),
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				)
		}),
	)
}

type ShownScreenshot = (typeof ShownScreenshots.success.Type)[number]

/** The screenshot groups, after each change. */
class ScreenshotGroups extends Query.StreamService<ScreenshotGroups>()('playing/ScreenshotGroups', {
	success: Schema.Array(ScreenshotGroup),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.WatchScreenshotGroups().pipe(
					Stream.tapError((error) => Effect.logWarning('Lost the screenshot groups', error)),
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}

const failed = (error: { readonly message: string }) =>
	new ScreenshotActionFailed({ reason: error.message })

/** Shows the screenshot in its folder. */
class RevealScreenshot extends Command.Service<RevealScreenshot>()('playing/RevealScreenshot', {
	args: { path: Schema.String },
	error: ScreenshotActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Opener.Opener,
			(opener) =>
				({ path }) =>
					opener.revealItemInDir(path).pipe(Effect.mapError(failed)),
		),
	)
}

/** Puts the screenshot's image on the clipboard. */
class CopyScreenshot extends Command.Service<CopyScreenshot>()('playing/CopyScreenshot', {
	args: { path: Schema.String },
	error: ScreenshotActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			FileSystem.FileSystem,
			(fs) =>
				({ path }) =>
					fs.readFile(path).pipe(
						Effect.mapError(failed),
						Effect.flatMap((bytes) =>
							Effect.tryPromise({
								try: () =>
									navigator.clipboard.write([
										new ClipboardItem({
											'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
										}),
									]),
								catch: () => new ScreenshotActionFailed({ reason: 'Could not copy the image.' }),
							}),
						),
					),
		),
	)
}

/** Waits a moment, so a "Copied" check shows for a while. */
class ForgetCopied extends Command.Service<ForgetCopied>()('playing/ForgetCopied', {
	args: { id: Schema.String },
	success: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ id }) => Effect.sleep('2 seconds').pipe(Effect.as(id))),
	)
}

/** Saves an edited screenshot as a copy beside it, or over it. Gives the saved screenshot's id. */
export class SaveEditedScreenshot extends Command.Service<SaveEditedScreenshot>()(
	'playing/SaveEditedScreenshot',
	{
		args: { key: ScreenshotKey, image: Schema.Uint8Array, replace: Schema.Boolean },
		success: Schema.String,
		error: ScreenshotActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (args) => desktop.SaveEditedScreenshot(args).pipe(Effect.mapError(failed)),
		),
	)
}

const ScreenshotChange = Schema.TaggedUnion({
	Delete: { keys: Schema.Array(ScreenshotKey) },
	Move: { keys: Schema.Array(ScreenshotKey), targetInstanceId: Schema.String },
	CreateGroup: { name: Schema.String, screenshotIds: Schema.Array(Schema.String) },
	RenameGroup: { id: Schema.String, name: Schema.String },
	DeleteGroup: { id: Schema.String },
	SetGroup: { screenshotIds: Schema.Array(Schema.String), groupId: Schema.NullOr(Schema.String) },
})
type ScreenshotChange = typeof ScreenshotChange.Type

export class ChangeScreenshots extends Command.Service<ChangeScreenshots>()(
	'playing/ChangeScreenshots',
	{
		args: { change: ScreenshotChange },
		error: ScreenshotActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => ({ change }) => {
			const call = (() => {
				switch (change._tag) {
					case 'Delete':
						return desktop.DeleteScreenshots(change)
					case 'Move':
						return desktop.MoveScreenshots(change)
					case 'CreateGroup':
						return desktop.CreateScreenshotGroup(change)
					case 'RenameGroup':
						return desktop.RenameScreenshotGroup(change)
					case 'DeleteGroup':
						return desktop.DeleteScreenshotGroup(change)
					case 'SetGroup':
						return desktop.SetScreenshotGroup(change)
				}
			})()
			return call.pipe(Effect.asVoid, Effect.mapError(failed))
		}),
	)
}

/** Asks where to save a ZIP of the screenshots, then writes it. Answers false when none was picked. */
export class ExportScreenshots extends Command.Service<ExportScreenshots>()(
	'playing/ExportScreenshots',
	{
		args: { keys: Schema.Array(ScreenshotKey), fileName: Schema.String, filterName: Schema.String },
		success: Schema.Boolean,
		error: ScreenshotActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const dialog = yield* Dialog.Dialog
			return ({ keys, fileName, filterName }) =>
				Effect.gen(function* () {
					const exportPath = yield* dialog.save({
						defaultPath: fileName,
						filters: [{ name: filterName, extensions: ['zip'] }],
					})
					if (exportPath === undefined) return false
					yield* desktop.ExportScreenshots({ keys, exportPath }).pipe(Effect.mapError(failed))
					return true
				})
		}),
	)
}

const Selected = Schema.Struct({
	id: Schema.String,
	instanceId: Schema.String,
	fileName: Schema.String,
	groupId: Schema.NullOr(Schema.String),
})
type Selected = typeof Selected.Type

const Message = UiSchema.TaggedEnum({
	ChangedSearch: { search: Schema.String },
	PickedSort: { sortBy: ScreenshotSort },
	PickedGroupBy: { groupBy: ScreenshotGroupBy },
	ClickedOpen: { id: Schema.String },
	ClosedViewer: {},
	ClickedEdit: {},
	FinishedEditing: {},
	SavedEdit: { id: Schema.String, png: Schema.Uint8Array, replace: Schema.Boolean },
	SavedScreenshot: { id: Schema.String },
	ClickedCopy: { id: Schema.String, path: Schema.String },
	Copied: { id: Schema.String },
	ForgotCopied: { id: Schema.String },
	ClickedReveal: { path: Schema.String },
	ClickedDelete: { key: ScreenshotKey },
	ConfirmedDelete: {},
	CancelledDelete: {},
	ToggledSelected: { screenshot: Selected },
	ClearedSelection: {},
	ClickedDeleteSelected: {},
	ClickedExport: { fileName: Schema.String, filterName: Schema.String },
	Exported: { picked: Schema.Boolean },
	PickedMoveTarget: { instanceId: Schema.String },
	PickedGroup: { groupId: Schema.NullOr(Schema.String) },
	ClickedNewGroup: {},
	ClickedRenameGroup: { group: ScreenshotGroup },
	ChangedGroupName: { name: Schema.String },
	ConfirmedGroupName: {},
	CancelledGroupName: {},
	ClickedDeleteGroup: { group: ScreenshotGroup },
	ConfirmedDeleteGroup: {},
	CancelledDeleteGroup: {},
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
type Message = typeof Message.Type

const finished = Command.match({
	onSuccess: () => Message.FinishedAction(),
	onFailure: (error: ScreenshotActionFailed) => Message.FailedAction({ reason: error.reason }),
})

const change = (screenshotChange: ScreenshotChange) =>
	ChangeScreenshots.make({ change: screenshotChange }).pipe(finished)

const keyOf = ({ instanceId, fileName }: ScreenshotKey) => ({ instanceId, fileName })

/**
 * The screenshots of one instance (its Screenshots tab) or of every instance (the Screenshots
 * page), searched, sorted and grouped. A screenshot opens in the viewer, which edits it; selected
 * ones are exported, moved, grouped or deleted together.
 */
export const ScreenshotsNoDeps = Html.component({
	name: 'Screenshots',
	props: Schema.Struct({ instanceId: Schema.NullOr(Schema.String) }),
	model: Schema.Struct({
		search: Schema.String,
		sortBy: ScreenshotSort,
		groupBy: ScreenshotGroupBy,
		selected: Schema.Array(Selected),
		/** The screenshots the delete confirmation is for. */
		deleting: Schema.NullOr(Schema.Array(ScreenshotKey)),
		/** The group being named: a new one for the selection when `id` is null. */
		naming: Schema.NullOr(Schema.Struct({ id: Schema.NullOr(Schema.String), name: Schema.String })),
		deletingGroup: Schema.NullOr(ScreenshotGroup),
		/** The screenshot the viewer shows, and whether it is being edited. */
		viewing: Schema.NullOr(Schema.String),
		editing: Schema.Boolean,
		/** The screenshot just copied, which shows a check for a moment. */
		copied: Schema.NullOr(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		screenshots: { query: ShownScreenshots, args: () => ({}) },
		groups: { query: ScreenshotGroups, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
	},
}).make({
	init: ({ props }) => ({
		search: '',
		sortBy: 'newest',
		groupBy: props.instanceId === null ? 'instance' : 'date',
		selected: [],
		deleting: null,
		naming: null,
		deletingGroup: null,
		viewing: null,
		editing: false,
		copied: null,
	}),
	update: {
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		PickedSort: ($, { sortBy }) => $.evolve({ sortBy }),
		PickedGroupBy: ($, { groupBy }) => $.evolve({ groupBy }),
		ClickedOpen: ($, { id }) => $.evolve({ viewing: id, editing: false }),
		ClosedViewer: ($) => $.evolve({ viewing: null, editing: false }),
		ClickedEdit: ($) => $.evolve({ editing: true }),
		FinishedEditing: ($) => $.evolve({ editing: false }),
		SavedEdit: ($, { id, png, replace }) => {
			const shot = AsyncResult.isSuccess($.queries.screenshots)
				? $.queries.screenshots.value.find((each) => each.id === id)
				: undefined
			return shot === undefined
				? $.model
				: $.run(
						SaveEditedScreenshot.make({ key: keyOf(shot), image: png, replace }).pipe(
							Command.match({
								onSuccess: (savedId) => Message.SavedScreenshot({ id: savedId }),
								onFailure: (error) => Message.FailedAction({ reason: error.reason }),
							}),
						),
					)
		},
		// A copy shows once the screenshots list has it; until then the viewer stays on the original.
		SavedScreenshot: ($, { id }) =>
			$.evolve({
				editing: false,
				viewing:
					AsyncResult.isSuccess($.queries.screenshots) &&
					$.queries.screenshots.value.some((shot) => shot.id === id)
						? id
						: $.model.viewing,
			}),
		ClickedCopy: ($, { id, path }) =>
			$.run(
				CopyScreenshot.make({ path }).pipe(
					Command.match({
						onSuccess: () => Message.Copied({ id }),
						onFailure: (error) => Message.FailedAction({ reason: error.reason }),
					}),
				),
			),
		Copied: ($, { id }) =>
			$.evolve({ copied: id }).run(
				ForgetCopied.make({ id }).pipe(
					Command.map((forgotten) => Message.ForgotCopied({ id: forgotten })),
				),
			),
		ForgotCopied: ($, { id }) => ($.model.copied === id ? $.evolve({ copied: null }) : $.model),
		ClickedReveal: ($, { path }) => $.run(RevealScreenshot.make({ path }).pipe(finished)),
		ClickedDelete: ($, { key }) => $.evolve({ deleting: [key] }),
		CancelledDelete: ($) => $.evolve({ deleting: null }),
		ConfirmedDelete: ($) => {
			const keys = $.model.deleting
			// The viewer covers the page, so a delete while it is open is of the screenshot it shows.
			const closed = $.evolve({ deleting: null, selected: [], viewing: null, editing: false })
			return keys === null ? closed : closed.run(change({ _tag: 'Delete', keys }))
		},
		ToggledSelected: ($, { screenshot }) =>
			$.evolve({
				selected: $.model.selected.some((shot) => shot.id === screenshot.id)
					? $.model.selected.filter((shot) => shot.id !== screenshot.id)
					: [...$.model.selected, screenshot],
			}),
		ClearedSelection: ($) => $.evolve({ selected: [] }),
		ClickedDeleteSelected: ($) => $.evolve({ deleting: $.model.selected.map(keyOf) }),
		ClickedExport: ($, { fileName, filterName }) =>
			$.run(
				ExportScreenshots.make({
					keys: $.model.selected.map(keyOf),
					fileName,
					filterName,
				}).pipe(
					Command.match({
						onSuccess: (picked) => Message.Exported({ picked }),
						onFailure: (error) => Message.FailedAction({ reason: error.reason }),
					}),
				),
			),
		Exported: ($, { picked }) =>
			picked
				? $.evolve({ selected: [] }).send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.exported),
								type: 'success',
							},
						}),
					)
				: $.model,
		PickedMoveTarget: ($, { instanceId }) =>
			$.evolve({ selected: [] }).run(
				change({
					_tag: 'Move',
					keys: $.model.selected.filter((shot) => shot.instanceId !== instanceId).map(keyOf),
					targetInstanceId: instanceId,
				}),
			),
		PickedGroup: ($, { groupId }) =>
			$.evolve({ selected: [] }).run(
				change({
					_tag: 'SetGroup',
					screenshotIds: $.model.selected.map((shot) => shot.id),
					groupId,
				}),
			),
		ClickedNewGroup: ($) => $.evolve({ naming: { id: null, name: '' } }),
		ClickedRenameGroup: ($, { group }) => $.evolve({ naming: group }),
		ChangedGroupName: ($, { name }) =>
			$.model.naming === null ? $.model : $.evolve({ naming: { ...$.model.naming, name } }),
		ConfirmedGroupName: ($) => {
			const naming = $.model.naming
			if (naming === null || naming.name.trim() === '') return $.model
			if (naming.id !== null)
				return $.evolve({ naming: null }).run(
					change({ _tag: 'RenameGroup', id: naming.id, name: naming.name }),
				)
			return $.evolve({ naming: null, selected: [], groupBy: 'group' }).run(
				change({
					_tag: 'CreateGroup',
					name: naming.name,
					screenshotIds: $.model.selected.map((shot) => shot.id),
				}),
			)
		},
		CancelledGroupName: ($) => $.evolve({ naming: null }),
		ClickedDeleteGroup: ($, { group }) => $.evolve({ deletingGroup: group }),
		CancelledDeleteGroup: ($) => $.evolve({ deletingGroup: null }),
		ConfirmedDeleteGroup: ($) => {
			const group = $.model.deletingGroup
			const closed = $.evolve({ deletingGroup: null })
			return group === null ? closed : closed.run(change({ _tag: 'DeleteGroup', id: group.id }))
		},
		FailedAction: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		FinishedAction: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const everyInstance = h.props.instanceId === null
		const all = AsyncResult.isSuccess(h.queries.screenshots) ? h.queries.screenshots.value : null
		const groups = AsyncResult.isSuccess(h.queries.groups) ? h.queries.groups.value : []
		const instances = AsyncResult.isSuccess(h.queries.instances) ? h.queries.instances.value : []
		const sections =
			all === null
				? []
				: screenshotSections(all, {
						instanceId: h.props.instanceId,
						search: model.search,
						sortBy: model.sortBy,
						groupBy: model.groupBy,
						groups,
						now: DateTime.makeZonedUnsafe(DateTime.nowUnsafe(), {
							timeZone: DateTime.zoneMakeLocal(),
						}),
					})
		const anyAtAll =
			all !== null && all.some((shot) => everyInstance || shot.instanceId === h.props.instanceId)
		const selectedIds = new Set(model.selected.map((shot) => shot.id))
		const shown = sections.flatMap((section) => section.screenshots)
		const viewed = shown.find((shot) => shot.id === model.viewing)
		const exportName =
			(everyInstance
				? undefined
				: instances.find((instance) => instance.id === h.props.instanceId)?.name
			)?.replace(/[\\/:*?"<>|]/g, '-') ?? intl.formatMessage(messages.heading)
		return h.div
			.class(
				'flex h-full w-full flex-col gap-3',
				all !== null && !anyAtAll && 'justify-center',
				model.selected.length > 0 && 'pb-20',
			)
			.children(
				everyInstance &&
					anyAtAll &&
					h.h1
						.class('m-0 text-2xl font-bold text-contrast')
						.children(intl.formatMessage(messages.heading)),
				anyAtAll && toolbar(h, intl, model),
				all !== null &&
					!anyAtAll &&
					empty(
						h,
						intl.formatMessage(messages.emptyHeading),
						intl.formatMessage(messages.emptyDescription),
					),
				anyAtAll &&
					sections.length === 0 &&
					empty(
						h,
						intl.formatMessage(messages.noResultsHeading),
						intl.formatMessage(messages.noResultsDescription),
					),
				anyAtAll &&
					sections.map((section) =>
						sectionView(h, intl, section, {
							showTitle: model.groupBy !== 'none',
							showInstance: everyInstance && model.groupBy !== 'instance',
							selectedIds,
						}),
					),
				model.selected.length > 0 &&
					selectionBar(h, intl, {
						selected: model.selected,
						groups,
						instances,
						exportName: intl.formatMessage(messages.exportFilename, { name: exportName }),
					}),
				ImageViewerEditor(h, {
					key: 'viewer',
					props: {
						items: shown.map((shot) => viewerItem(intl, shot, everyInstance)),
						activeId: model.viewing,
						editing: model.editing,
						saving: h.isRunning(SaveEditedScreenshot),
					},
					onEmit: {
						Show: ({ id }) => Message.ClickedOpen({ id }),
						Hide: () => Message.ClosedViewer(),
						RequestedEdit: () => Message.ClickedEdit(),
						FinishedEditing: () => Message.FinishedEditing(),
						Save: ({ id, png, mode }) =>
							Message.SavedEdit({ id, png, replace: mode === 'replace_edit' }),
						Failed: ({ reason }) => Message.FailedAction({ reason }),
					},
					slots: {
						actions: viewed === undefined ? [] : viewerActions(h, intl, viewed, model.copied),
					},
				}),
				ConfirmModal(h, {
					key: 'delete',
					props: {
						open: model.deleting !== null,
						title: intl.formatMessage(
							(model.deleting?.length ?? 0) > 1 ? messages.bulkDeleteTitle : messages.deleteTitle,
						),
						description:
							(model.deleting?.length ?? 0) > 1
								? intl.formatMessage(messages.bulkDeleteDescription, {
										count: model.deleting?.length ?? 0,
									})
								: intl.formatMessage(messages.deleteDescription, {
										name: model.deleting?.[0]?.fileName ?? '',
									}),
						proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
						danger: true,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDelete(),
						Hide: () => Message.CancelledDelete(),
						AfterHide: () => undefined,
					},
				}),
				NewModal(h, {
					key: 'group-name',
					props: {
						open: model.naming !== null,
						header: intl.formatMessage(
							model.naming?.id === null ? messages.newGroup : messages.renameGroup,
						),
						width: '420px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.CancelledGroupName(), AfterHide: () => undefined },
					slots: {
						body: h.form
							.on('submit', Message.ConfirmedGroupName(), { preventDefault: true })
							.children(
								model.naming !== null &&
									Input(h, {
										key: 'group-name-input',
										value: model.naming.name,
										placeholder: intl.formatMessage(messages.groupName),
										onInput: (value) => Message.ChangedGroupName({ name: String(value ?? '') }),
									}),
							),
						actions: h.div.class('flex justify-end gap-2').children(
							Button(h, {})
								.on('click', Message.CancelledGroupName())
								.children(intl.formatMessage(commonMessages.cancelButton)),
							Button(h, {
								type: 'colored',
								color: 'brand',
								disabled: (model.naming?.name.trim() ?? '') === '',
							})
								.on('click', Message.ConfirmedGroupName())
								.children(intl.formatMessage(messages.save)),
						),
					},
				}),
				ConfirmModal(h, {
					key: 'delete-group',
					props: {
						open: model.deletingGroup !== null,
						title: intl.formatMessage(messages.deleteGroup),
						description: intl.formatMessage(messages.deleteGroupDescription),
						proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
						danger: true,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDeleteGroup(),
						Hide: () => Message.CancelledDeleteGroup(),
						AfterHide: () => undefined,
					},
				}),
			)
	},
})

const viewerItem = (
	intl: VIntl,
	shot: ShownScreenshot,
	everyInstance: boolean,
): ImageViewerItem => {
	const date = formatDateTime(intl, DateTime.toEpochMillis(shot.createdAt), {
		dateStyle: 'long',
		timeStyle: 'short',
	})
	return {
		id: shot.id,
		src: shot.url,
		alt: shot.fileName,
		title: shot.fileName,
		description: everyInstance
			? intl.formatMessage(messages.instanceAndDate, { instance: shot.instanceName, date })
			: date,
		path: shot.path,
	}
}

/** The viewer's buttons for the screenshot it shows: copy, show in folder and delete. */
const viewerActions = (
	h: Html.H<Message>,
	intl: VIntl,
	shot: ShownScreenshot,
	copied: string | null,
) => {
	const isCopied = copied === shot.id
	const action = (key: string, label: string, icon: typeof TrashIcon, message: Message) =>
		Tooltip(h, {
			key,
			text: label,
			trigger: IconButton(h, { label, type: 'quiet' })
				.class(
					key === 'delete' &&
						'hover:!bg-red focus-visible:!bg-red hover:!text-[var(--color-accent-contrast)] focus-visible:!text-[var(--color-accent-contrast)]',
				)
				.on('click', message)
				.children(icon(h).class(isCopied && key === 'copy' && 'text-brand')),
		})
	return [
		action(
			'copy',
			intl.formatMessage(isCopied ? messages.copied : messages.copy),
			isCopied ? CheckIcon : ClipboardCopyIcon,
			Message.ClickedCopy({ id: shot.id, path: shot.path }),
		),
		action(
			'reveal',
			intl.formatMessage(messages.showInFolder),
			FolderOpenIcon,
			Message.ClickedReveal({ path: shot.path }),
		),
		action(
			'delete',
			intl.formatMessage(commonMessages.deleteLabel),
			TrashIcon,
			Message.ClickedDelete({ key: keyOf(shot) }),
		),
	]
}

const empty = (h: Html.H<Message>, heading: string, description: string) =>
	h.div
		.key('empty')
		.class('flex items-center justify-center')
		.children(EmptyState(h, { type: 'no-images', heading, description }))

const toolbar = (
	h: Html.H<Message>,
	intl: VIntl,
	model: {
		readonly search: string
		readonly sortBy: ScreenshotSort
		readonly groupBy: ScreenshotGroupBy
	},
) =>
	h.div.class('flex flex-wrap items-center gap-2').children(
		Input(h, {
			key: 'search',
			value: model.search,
			icon: SearchIcon,
			type: 'text',
			placeholder: intl.formatMessage(messages.search),
			clearable: true,
			wrapperClass: 'min-w-[16rem] flex-1',
			onInput: (value) => Message.ChangedSearch({ search: String(value ?? '') }),
			onClear: Message.ChangedSearch({ search: '' }),
		}),
		Combobox(h, {
			key: 'sort',
			prefix: ArrowUpDownIcon(h).class('size-5 text-primary'),
			label: intl.formatMessage(messages.sortBy),
			class: 'w-max',
			menuClass: 'min-w-40',
			value: model.sortBy,
			options: ScreenshotSort.literals.map((sort) => ({
				value: sort,
				label: intl.formatMessage(sortLabels[sort]),
			})),
			onSelect: (sortBy) => Message.PickedSort({ sortBy }),
		}),
		Combobox(h, {
			key: 'group-by',
			prefix: LayoutGridIcon(h).class('size-5 text-primary'),
			label: intl.formatMessage(messages.groupBy),
			class: 'w-max',
			menuClass: 'min-w-40',
			value: model.groupBy,
			options: ScreenshotGroupBy.literals.map((groupBy) => ({
				value: groupBy,
				label: intl.formatMessage(groupByLabels[groupBy]),
			})),
			onSelect: (groupBy) => Message.PickedGroupBy({ groupBy }),
		}),
	)

const sectionName = (intl: VIntl, title: SectionTitle) => {
	switch (title._tag) {
		case 'All':
			return intl.formatMessage(messages.all)
		case 'Group':
			return title.group?.name ?? intl.formatMessage(messages.ungrouped)
		case 'Instance':
			return title.name
		case 'Recent':
			return intl.formatMessage(messages[title.when])
		case 'Month':
			return formatDateTime(intl, DateTime.toEpochMillis(title.firstDay), {
				month: 'long',
				year: 'numeric',
			})
	}
}

const sectionView = (
	h: Html.H<Message>,
	intl: VIntl,
	section: ScreenshotSection<ShownScreenshot>,
	options: {
		readonly showTitle: boolean
		readonly showInstance: boolean
		readonly selectedIds: ReadonlySet<string>
	},
) => {
	const group = section.title._tag === 'Group' ? section.title.group : null
	const groupAction = (key: string, label: string, icon: typeof TrashIcon, message: Message) =>
		Tooltip(h, {
			key: `${key}:${section.key}`,
			text: label,
			trigger: IconButton(h, { label, type: 'quiet', size: 'sm' })
				.on('click', message)
				.children(icon(h)),
		})
	return h.section
		.key(section.key)
		.class('flex flex-col gap-2.5')
		.children(
			options.showTitle &&
				h.div
					.class('flex items-center gap-2')
					.children(
						h.h2
							.class('m-0 flex items-center gap-2 text-base font-semibold text-primary')
							.children(
								sectionName(intl, section.title),
								h.span
									.class(
										'rounded-full border border-solid border-surface-3 bg-surface-2 px-2 text-sm font-medium',
									)
									.children(String(section.screenshots.length)),
							),
						group !== null &&
							h.div
								.class('ml-auto flex gap-1')
								.children(
									groupAction(
										'rename',
										intl.formatMessage(messages.renameGroup),
										EditIcon,
										Message.ClickedRenameGroup({ group }),
									),
									groupAction(
										'delete',
										intl.formatMessage(messages.deleteGroup),
										TrashIcon,
										Message.ClickedDeleteGroup({ group }),
									),
								),
					),
			h.div.class('grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3').children(
				section.screenshots.map((shot) =>
					card(h, intl, shot, {
						showInstance: options.showInstance,
						selected: options.selectedIds.has(shot.id),
						selecting: options.selectedIds.size > 0,
					}),
				),
			),
		)
}

/**
 * A screenshot's card. The image opens it, or toggles it while some are selected; the buttons over
 * it act on it.
 */
const card = (
	h: Html.H<Message>,
	intl: VIntl,
	shot: ShownScreenshot,
	{
		showInstance,
		selected,
		selecting,
	}: { readonly showInstance: boolean; readonly selected: boolean; readonly selecting: boolean },
) => {
	const toggle = Message.ToggledSelected({
		screenshot: {
			id: shot.id,
			instanceId: shot.instanceId,
			fileName: shot.fileName,
			groupId: shot.groupId,
		},
	})
	const action = (
		key: string,
		label: string,
		icon: typeof TrashIcon,
		message: Message,
		color?: 'red',
	) =>
		Tooltip(h, {
			key: `${key}:${shot.id}`,
			text: label,
			trigger: IconButton(h, { label, type: 'quiet', ...(color === undefined ? {} : { color }) })
				.class('bg-surface-2 text-contrast hover:bg-surface-3')
				.on('click', message)
				.children(icon(h)),
		})
	return h.article
		.key(shot.id)
		.class(
			'group/card card-shadow relative aspect-video overflow-hidden rounded-xl border border-solid bg-button-bg',
			selected ? 'border-brand outline outline-2 outline-brand' : 'border-divider',
		)
		.children(
			h.button
				.attrs({
					type: 'button',
					'aria-label': intl.formatMessage(messages.open, { name: shot.fileName }),
				})
				.class('absolute inset-0 cursor-pointer border-0 bg-transparent p-0')
				.on('click', selecting ? toggle : Message.ClickedOpen({ id: shot.id }))
				.children(
					h.img
						.attrs({
							src: shot.url,
							alt: shot.fileName,
							loading: 'lazy',
							decoding: 'async',
							draggable: 'false',
						})
						.class('h-full w-full object-cover'),
				),
			h.button
				.attrs({
					type: 'button',
					role: 'checkbox',
					'aria-checked': selected ? 'true' : 'false',
					'aria-label': intl.formatMessage(messages.select, { name: shot.fileName }),
				})
				.class(
					'absolute left-2 top-2 flex size-7 cursor-pointer items-center justify-center rounded-lg border-2 border-solid p-0 transition-opacity',
					selected
						? 'border-brand bg-brand text-brand-inverted'
						: 'border-contrast bg-surface-1/60 text-transparent',
					selected || selecting
						? 'opacity-100'
						: 'opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100',
				)
				.on('click', toggle)
				.children(CheckIcon(h).class('size-4')),
			h.div
				.class(
					'pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-surface-1 to-transparent p-3 pt-16 text-contrast opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100',
				)
				.children(
					h.div.class('min-w-0').children(
						h.div.class('truncate text-sm font-semibold').children(shot.fileName),
						h.div.class('truncate text-xs text-secondary').children(
							showInstance
								? shot.instanceName
								: formatDateTime(intl, DateTime.toEpochMillis(shot.createdAt), {
										dateStyle: 'medium',
										timeStyle: 'short',
									}),
						),
					),
					h.div.class('pointer-events-auto flex shrink-0 gap-1').children(
						showInstance &&
							h.a
								.key(`go:${shot.id}`)
								.attrs({
									href: AppRoute.InstanceScreenshots.href({ params: { id: shot.instanceId } }),
									'aria-label': intl.formatMessage(messages.goToInstance),
									title: intl.formatMessage(messages.goToInstance),
								})
								.class(
									'flex size-9 items-center justify-center rounded-xl bg-surface-2 text-contrast hover:bg-surface-3',
								)
								.children(ExternalIcon(h)),
						action(
							'reveal',
							intl.formatMessage(messages.showInFolder),
							FolderOpenIcon,
							Message.ClickedReveal({ path: shot.path }),
						),
						action(
							'delete',
							intl.formatMessage(commonMessages.deleteLabel),
							TrashIcon,
							Message.ClickedDelete({
								key: { instanceId: shot.instanceId, fileName: shot.fileName },
							}),
							'red',
						),
					),
				),
		)
}

/** What can be done to the selected screenshots, floating at the bottom of the window. */
const selectionBar = (
	h: Html.H<Message>,
	intl: VIntl,
	{
		selected,
		groups,
		instances,
		exportName,
	}: {
		readonly selected: ReadonlyArray<Selected>
		readonly groups: ReadonlyArray<ScreenshotGroup>
		readonly instances: ReadonlyArray<{ readonly id: string; readonly name: string }>
		readonly exportName: string
	},
) => {
	const action = (label: string, icon: typeof TrashIcon) => [
		icon(h).class('size-5'),
		h.span.class('hidden sm:inline').children(label),
	]
	const menu = (
		key: string,
		label: string,
		icon: typeof TrashIcon,
		items: ReadonlyArray<readonly [string, string, Message]>,
	) =>
		FloatingMenu(h, {
			key,
			props: {
				label,
				side: 'top',
				align: 'center',
				closeOnClick: true,
				disabled: items.length === 0,
				class:
					'btn-wrapper flex h-10 cursor-pointer items-center gap-2 rounded-xl border-none bg-transparent px-3 text-base font-medium text-primary hover:bg-button-bg hover:text-contrast disabled:cursor-not-allowed disabled:opacity-50',
			},
			slots: {
				default: action(label, icon),
				popper: h.div
					.attr('role', 'menu')
					.class('flex max-h-80 min-w-48 flex-col overflow-y-auto p-1')
					.children(
						items.map(([itemKey, itemLabel, message]) =>
							h.button
								.key(itemKey)
								.attrs({ type: 'button', role: 'menuitem' })
								.class(
									'w-full cursor-pointer truncate rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-button-bg hover:text-contrast',
								)
								.on('click', message)
								.children(itemLabel),
						),
					),
			},
		})
	const movable = instances.filter((instance) =>
		selected.some((shot) => shot.instanceId !== instance.id),
	)
	return h.div
		.key('selection')
		.attrs({ role: 'toolbar', 'aria-label': intl.formatMessage(messages.selectionAriaLabel) })
		.class(
			'card-shadow fixed bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-2xl border border-solid border-surface-5 bg-surface-3 p-1.5',
		)
		.children(
			h.span
				.class('px-3 text-base font-semibold tabular-nums text-contrast')
				.children(intl.formatMessage(messages.selectedCount, { count: selected.length })),
			Button(h, { type: 'quiet' })
				.on('click', Message.ClearedSelection())
				.children(action(intl.formatMessage(messages.clear), XIcon)),
			h.div.class('mx-1 h-6 w-px bg-surface-5'),
			Button(h, { type: 'quiet' })
				.on('click', Message.ClickedNewGroup())
				.children(action(intl.formatMessage(messages.newGroup), SquarePlusIcon)),
			menu(
				'add-to-group',
				intl.formatMessage(messages.addToGroup),
				LayoutGridIcon,
				groups.map((group) => [group.id, group.name, Message.PickedGroup({ groupId: group.id })]),
			),
			selected.some((shot) => shot.groupId !== null) &&
				Button(h, { type: 'quiet' })
					.on('click', Message.PickedGroup({ groupId: null }))
					.children(action(intl.formatMessage(messages.removeFromGroup), MinusIcon)),
			menu(
				'move-to',
				intl.formatMessage(messages.moveTo),
				MoveIcon,
				movable.map((instance) => [
					instance.id,
					instance.name,
					Message.PickedMoveTarget({ instanceId: instance.id }),
				]),
			),
			Button(h, { type: 'quiet' })
				.on(
					'click',
					Message.ClickedExport({
						fileName: exportName,
						filterName: intl.formatMessage(messages.zipArchive),
					}),
				)
				.children(action(intl.formatMessage(messages.exportZip), FileArchiveIcon)),
			h.div.class('mx-1 h-6 w-px bg-surface-5'),
			Button(h, { type: 'quiet', color: 'red' })
				.on('click', Message.ClickedDeleteSelected())
				.children(action(intl.formatMessage(commonMessages.deleteLabel), TrashIcon)),
		)
}

export const Screenshots = ScreenshotsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			ShownScreenshots.layer,
			ScreenshotGroups.layer,
			LocalInstances.layer,
			RevealScreenshot.layer,
			CopyScreenshot.layer,
			ForgetCopied.layer,
			SaveEditedScreenshot.layer,
			ChangeScreenshots.layer,
			ExportScreenshots.layer,
		),
	),
)
