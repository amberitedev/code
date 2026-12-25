import { Desktop } from '@amberite/client-runtime/desktop'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import {
	Screenshot,
	ScreenshotActionFailed,
	ScreenshotGroup,
	ScreenshotKey,
} from '@amberite/contracts/desktop'
import type { Instance } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { DragPreviewStack } from '@amberite/ui/components/base/DragPreviewStack'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import {
	FloatingActionBar,
	FloatingActionBarButton,
	FloatingActionBarDivider,
} from '@amberite/ui/components/base/FloatingActionBar'
import { GroupedRows } from '@amberite/ui/components/base/GroupedRows'
import { GroupHeader } from '@amberite/ui/components/base/GroupHeader'
import { GroupMenu } from '@amberite/ui/components/base/GroupMenu'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import {
	ImageViewerEditor,
	type ImageViewerItem,
} from '@amberite/ui/components/image-viewer-editor/ImageViewerEditor'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import type { Icon } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, groupingMessages } from '@amberite/ui/utils/common-messages'
import CameraIcon from '@modrinth/assets/icons/camera.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import FileArchiveIcon from '@modrinth/assets/icons/file-archive.svg?view'
import FilterXIcon from '@modrinth/assets/icons/filter-x.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import ImageOffIcon from '@modrinth/assets/icons/image-off.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import SquarePlusIcon from '@modrinth/assets/icons/square-plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import { Dialog, FileUrls, Opener } from '@rsfx/platform-tauri'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Query, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { FileUrl } from '../../components/InstanceIcon.ts'
import { AppRoute } from '../../routes.ts'
import { KeptScreenshotsView, SaveScreenshotsView } from '../keptScreenshotsView.ts'
import {
	defaultScreenshotsView,
	MAX_GROUP_NAME_LENGTH,
	nextGroupNumber,
	ScreenshotGroupBy,
	type ScreenshotSection,
	screenshotSections,
	ScreenshotSort,
	ScreenshotsView,
	type SectionTitle,
} from '../screenshots.ts'
import { DropOutline } from './DropOutline.ts'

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
	errorHeading: {
		id: 'app.screenshots.error-heading',
		defaultMessage: 'Failed to load screenshots',
	},
	searchLabel: { id: 'app.screenshots.search.label', defaultMessage: 'Search screenshots' },
	searchPlaceholder: {
		id: 'app.screenshots.search.placeholder',
		defaultMessage: 'Search {count, plural, one {# screenshot} other {# screenshots}}...',
	},
	sortDate: { id: 'app.screenshots.sort.date', defaultMessage: 'Date taken' },
	sortName: { id: 'app.screenshots.sort.name', defaultMessage: 'Name' },
	custom: { id: 'app.screenshots.group.custom', defaultMessage: 'Custom group' },
	instance: { id: 'app.screenshots.group.instance', defaultMessage: 'Instance' },
	date: { id: 'app.screenshots.group.date', defaultMessage: 'Date' },
	today: { id: 'app.screenshots.group.today', defaultMessage: 'Today' },
	yesterday: { id: 'app.screenshots.group.yesterday', defaultMessage: 'Yesterday' },
	thisWeek: { id: 'app.screenshots.group.this-week', defaultMessage: 'This week' },
	thisMonth: { id: 'app.screenshots.group.this-month', defaultMessage: 'This month' },
	all: { id: 'app.screenshots.group.all-screenshots', defaultMessage: 'All screenshots' },
	emptyGroup: {
		id: 'app.screenshots.group.empty',
		defaultMessage: 'Drag and drop to add screenshots.',
	},
	deleteGroupDescription: {
		id: 'app.screenshots.group.delete-description',
		defaultMessage: 'Screenshots in this group will become ungrouped.',
	},
	select: { id: 'app.screenshots.select', defaultMessage: 'Select {name}' },
	deselect: { id: 'app.screenshots.deselect', defaultMessage: 'Deselect {name}' },
	edit: { id: 'app.screenshots.edit', defaultMessage: 'Edit screenshot' },
	copy: { id: 'app.screenshots.copy', defaultMessage: 'Copy image' },
	copied: { id: 'app.screenshots.copied', defaultMessage: 'Copied' },
	moreActions: { id: 'app.screenshots.more-actions', defaultMessage: 'More actions' },
	showInFolder: { id: 'app.screenshots.show-in-folder', defaultMessage: 'Show in folder' },
	goToInstance: { id: 'app.screenshots.go-to-instance', defaultMessage: 'Go to instance' },
	instanceAndDate: {
		id: 'app.screenshots.preview.instance-and-date',
		defaultMessage: '{instance} · {date}',
	},
	deleteTitle: { id: 'app.screenshots.delete-title', defaultMessage: 'Delete screenshot' },
	deleteDescription: {
		id: 'app.screenshots.delete-description',
		defaultMessage: 'Permanently delete {name}? This action cannot be undone.',
	},
	deleteSuccess: { id: 'app.screenshots.delete-success', defaultMessage: 'Screenshot deleted' },
	selectionAriaLabel: {
		id: 'app.screenshots.selection.aria-label',
		defaultMessage: 'Selected screenshots',
	},
	exportZip: { id: 'app.screenshots.selection.export-zip', defaultMessage: 'Export ZIP' },
	zipArchive: { id: 'app.screenshots.selection.zip-archive', defaultMessage: 'ZIP archive' },
	globalExportFilename: {
		id: 'app.screenshots.selection.global-export-filename',
		defaultMessage: 'Amberite screenshots.zip',
	},
	instanceExportFilename: {
		id: 'app.screenshots.selection.instance-export-filename',
		defaultMessage: '{instance} screenshots.zip',
	},
	bulkDeleteTitle: {
		id: 'app.screenshots.selection.delete-title',
		defaultMessage: 'Delete selected screenshots',
	},
	bulkDeleteDescription: {
		id: 'app.screenshots.selection.delete-description',
		defaultMessage:
			'Delete {count, plural, one {# screenshot} other {# screenshots}}? This action cannot be undone.',
	},
	bulkDeleteSuccess: {
		id: 'app.screenshots.selection.delete-success',
		defaultMessage: '{count, plural, one {# screenshot deleted} other {# screenshots deleted}}',
	},
})

const groupByLabels = {
	none: groupingMessages.noGrouping,
	custom: messages.custom,
	instance: messages.instance,
	date: messages.date,
}

const failed = (error: { readonly message: string }) =>
	new ScreenshotActionFailed({ reason: error.message })

/** Every instance's screenshots, each with the URL that shows its file, after each change. */
class ShownScreenshots extends Query.StreamService<ShownScreenshots>()('playing/Screenshots', {
	success: Schema.Array(Schema.Struct({ ...Screenshot.fields, url: Schema.String })),
	error: ScreenshotActionFailed,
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
					Stream.mapError(failed),
					// The desktop host has no typed failure for a folder it could not read.
					Stream.catchDefect((defect) =>
						Stream.fail(new ScreenshotActionFailed({ reason: causeMessage(Cause.die(defect)) })),
					),
				)
		}),
	)
}

type ShownScreenshot = (typeof ShownScreenshots.success.Type)[number]

/** The screenshot groups, after each change. */
class ScreenshotGroups extends Query.StreamService<ScreenshotGroups>()('playing/ScreenshotGroups', {
	success: Schema.Array(ScreenshotGroup),
	error: ScreenshotActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () => desktop.WatchScreenshotGroups().pipe(Stream.mapError(failed)),
		),
	)
}

/** Opens the screenshots and their groups again after they failed to load. */
export class RetryScreenshots extends Command.Service<RetryScreenshots>()(
	'playing/RetryScreenshots',
	{
		invalidates: () => [ShownScreenshots.entry({}), ScreenshotGroups.entry({})],
	},
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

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

/** Waits `millis`, so a "Copied" check or a card's outline shows for a while. Gives `id` back. */
export class Wait extends Command.Service<Wait>()('playing/ScreenshotsWait', {
	args: { id: Schema.String, millis: Schema.Number },
	success: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ id, millis }) => Effect.sleep(millis).pipe(Effect.as(id))),
	)
}

/** Brings the card holding it into view, in the middle of the page. */
export const RevealCard = Mount.make('RevealScreenshotCard', {}, (marker: HTMLElement) =>
	Effect.sync(() => {
		marker.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
		return Component.noop
	}),
)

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

/** Makes a group holding the screenshots given, and gives its id. */
export class CreateScreenshotGroup extends Command.Service<CreateScreenshotGroup>()(
	'playing/CreateScreenshotGroup',
	{
		args: { name: Schema.String, screenshotIds: Schema.Array(Schema.String) },
		success: Schema.String,
		error: ScreenshotActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (args) =>
				desktop.CreateScreenshotGroup(args).pipe(
					Effect.map((group) => group.id),
					Effect.mapError(failed),
				),
		),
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

const Message = UiSchema.TaggedEnum({
	ChangedSearch: { search: Schema.String },
	PickedSort: { sort: ScreenshotSort },
	PickedGroupBy: { groupBy: ScreenshotGroupBy },
	ToggledSection: { key: Schema.String },
	ClickedCard: { id: Schema.String, shift: Schema.Boolean },
	ShowedInViewer: { id: Schema.String },
	ClosedViewer: {},
	/** Edit pressed on a card, which closes the viewer if the edit is cancelled, or in the viewer. */
	ClickedEdit: { id: Schema.String, fromCard: Schema.Boolean },
	FinishedEditing: {},
	SavedEdit: { id: Schema.String, png: Schema.Uint8Array, replace: Schema.Boolean },
	SavedScreenshot: { id: Schema.String },
	ClickedCopy: { id: Schema.String, path: Schema.String },
	Copied: { id: Schema.String },
	ForgotCopied: { id: Schema.String },
	ForgotHighlight: { id: Schema.String },
	LoadedImage: { id: Schema.String },
	ClickedRetry: {},
	ClickedReveal: { path: Schema.String },
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	ClickedDelete: { ids: Schema.Array(Schema.String) },
	ConfirmedDelete: {},
	CancelledDelete: {},
	Deleted: { ids: Schema.Array(Schema.String) },
	ToggledSelected: { id: Schema.String },
	ClearedSelection: {},
	ClickedExport: {},
	/** Screenshots were dropped on another section: a custom group, or an instance. */
	Dropped: { ids: Schema.Array(Schema.String), section: Schema.String },
	ClickedUngroup: {},
	Regrouped: {},
	ClickedNewGroup: {},
	CreatedGroup: { id: Schema.String },
	ChangedRenaming: { id: Schema.String, renaming: Schema.Boolean },
	RenamedGroup: { id: Schema.String, name: Schema.String },
	ClickedDeleteGroup: { id: Schema.String },
	ConfirmedDeleteGroup: {},
	CancelledDeleteGroup: {},
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
type Message = typeof Message.Type
type H = Html.H<Message>

const failedAction = (error: ScreenshotActionFailed) =>
	Message.FailedAction({ reason: error.reason })

const change = (screenshotChange: ScreenshotChange, done: Message = Message.FinishedAction()) =>
	ChangeScreenshots.make({ change: screenshotChange }).pipe(
		Command.match({ onSuccess: () => done, onFailure: failedAction }),
	)

const keyOf = ({ instanceId, fileName }: ScreenshotKey) => ({ instanceId, fileName })

const valueOf = <A, E>(result: AsyncResult.AsyncResult<ReadonlyArray<A>, E>): ReadonlyArray<A> =>
	AsyncResult.isSuccess(result) ? result.value : []

const pageOf = (props: { readonly instanceId: string | null }): 'global' | 'instance' =>
	props.instanceId === null ? 'global' : 'instance'

/** The page's own screenshots: one instance's, or every one's. */
const ownShots = (
	{ instanceId }: { readonly instanceId: string | null },
	result: AsyncResult.AsyncResult<ReadonlyArray<ShownScreenshot>, unknown>,
) => valueOf(result).filter((shot) => instanceId === null || shot.instanceId === instanceId)

const viewOf = (
	view: ScreenshotsView | null,
	kept: AsyncResult.AsyncResult<ScreenshotsView>,
): ScreenshotsView => view ?? (AsyncResult.isSuccess(kept) ? kept.value : defaultScreenshotsView)

/** The selected screenshots still on disk, also those the search hides. */
const picks = ({
	props,
	model,
	queries,
}: {
	readonly props: Parameters<typeof ownShots>[0]
	readonly model: { readonly selected: ReadonlyArray<string> }
	readonly queries: { readonly screenshots: Parameters<typeof ownShots>[1] }
}) => ownShots(props, queries.screenshots).filter((shot) => model.selected.includes(shot.id))

/**
 * The screenshots of one instance (its Screenshots tab) or of every instance (the Screenshots
 * page), searched, sorted and grouped. A screenshot opens in the viewer, which edits it; selected
 * ones are exported, grouped or deleted together, and dragged between groups or instances.
 */
export const ScreenshotsNoDeps = Html.component({
	name: 'Screenshots',
	props: Schema.Struct({ instanceId: Schema.NullOr(Schema.String) }),
	model: Schema.Struct({
		search: Schema.String,
		/** The layout once changed here. Until then it is the kept one. */
		view: Schema.NullOr(ScreenshotsView),
		selected: Schema.Array(Schema.String),
		/** The screenshots the delete confirmation is for. */
		deleting: Schema.NullOr(Schema.Array(Schema.String)),
		/** The group whose name is being typed over, such as one just made. */
		renaming: Schema.NullOr(Schema.String),
		deletingGroup: Schema.NullOr(Schema.String),
		/** The one open menu: a card's right-click menu, or its "more" menu. */
		menu: Schema.NullOr(Schema.String),
		/** The screenshot the viewer shows, and whether it is being edited. */
		viewing: Schema.NullOr(Schema.String),
		editing: Schema.Boolean,
		/** Cancelling the edit closes the viewer, as it was opened to edit. */
		closeAfterEditing: Schema.Boolean,
		/** The screenshot an edit was saved from, shown until the saved one is listed. */
		savedFrom: Schema.NullOr(Schema.String),
		/** The screenshot just saved, outlined for a moment. */
		highlighted: Schema.NullOr(Schema.String),
		/** The screenshots whose picture has loaded, which fade in. */
		loaded: Schema.Array(Schema.String),
		/** The screenshot just copied, which shows a check for a moment. */
		copied: Schema.NullOr(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		screenshots: { query: ShownScreenshots, args: () => ({}) },
		groups: { query: ScreenshotGroups, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
		view: { query: KeptScreenshotsView, args: ({ props }) => ({ page: pageOf(props) }) },
		icons: {
			queryMany: FileUrl,
			args: ({ queries }) =>
				Array.from(
					new Set(valueOf(queries.instances).flatMap(({ iconPath }) => iconPath ?? [])),
					(path) => ({ path }),
				),
		},
	},
}).make({
	init: () => ({
		search: '',
		view: null,
		selected: [],
		deleting: null,
		renaming: null,
		deletingGroup: null,
		menu: null,
		viewing: null,
		editing: false,
		closeAfterEditing: false,
		savedFrom: null,
		highlighted: null,
		loaded: [],
		copied: null,
	}),
	update: {
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		PickedSort: ($, { sort }) => {
			const view = { ...viewOf($.model.view, $.queries.view), sort }
			return $.evolve({ view }).run(SaveScreenshotsView.make({ page: pageOf($.props), view }))
		},
		PickedGroupBy: ($, { groupBy }) => {
			const view = { ...viewOf($.model.view, $.queries.view), groupBy }
			return $.evolve({ view }).run(SaveScreenshotsView.make({ page: pageOf($.props), view }))
		},
		ToggledSection: ($, { key }) => {
			const before = viewOf($.model.view, $.queries.view)
			const view = {
				...before,
				collapsed: before.collapsed.includes(key)
					? before.collapsed.filter((each) => each !== key)
					: [...before.collapsed, key],
			}
			return $.evolve({ view }).run(SaveScreenshotsView.make({ page: pageOf($.props), view }))
		},
		ClickedCard: ($, { id, shift }) =>
			shift ||
			// A selected screenshot can be deleted outside the App.
			picks($).length > 0
				? $.evolve({ selected: toggled($.model.selected, id) })
				: $.evolve({ ...viewerOn(id), menu: null }),
		ShowedInViewer: ($, { id }) => $.evolve(viewerOn(id)),
		ClosedViewer: ($) => $.evolve(viewerOn(null)),
		ClickedEdit: ($, { id, fromCard }) =>
			$.evolve({ ...viewerOn(id), editing: true, closeAfterEditing: fromCard, menu: null }),
		FinishedEditing: ($) =>
			$.evolve($.model.closeAfterEditing ? viewerOn(null) : { editing: false }),
		SavedEdit: ($, { id, png, replace }) => {
			const shot = valueOf($.queries.screenshots).find((each) => each.id === id)
			return shot === undefined
				? $.model
				: $.run(
						SaveEditedScreenshot.make({ key: keyOf(shot), image: png, replace }).pipe(
							Command.match({
								onSuccess: (savedId) => Message.SavedScreenshot({ id: savedId }),
								onFailure: failedAction,
							}),
						),
					)
		},
		SavedScreenshot: ($, { id }) =>
			$.evolve({
				...viewerOn(id),
				savedFrom: $.model.viewing,
				highlighted: id,
			}).run(
				Wait.make({ id, millis: 2400 }).pipe(
					Command.map((forgotten) => Message.ForgotHighlight({ id: forgotten })),
				),
			),
		// The saved screenshot's section stays open, as it was opened to show it.
		ForgotHighlight: ($, { id }) => {
			if ($.model.highlighted !== id) return $.model
			const before = viewOf($.model.view, $.queries.view)
			const section = screenshotSections(ownShots($.props, $.queries.screenshots), {
				...before,
				search: $.model.search,
				groups: valueOf($.queries.groups),
				renaming: null,
				now: now(),
			}).find(({ screenshots }) => screenshots.some((shot) => shot.id === id))
			if (section === undefined || !before.collapsed.includes(section.key))
				return $.evolve({ highlighted: null })
			const view = { ...before, collapsed: before.collapsed.filter((key) => key !== section.key) }
			return $.evolve({ highlighted: null, view }).run(
				SaveScreenshotsView.make({ page: pageOf($.props), view }),
			)
		},
		LoadedImage: ($, { id }) =>
			$.model.loaded.includes(id) ? $.model : $.evolve({ loaded: [...$.model.loaded, id] }),
		ClickedRetry: ($) =>
			$.run(RetryScreenshots.make({}).pipe(Command.map(() => Message.FinishedAction()))),
		ClickedCopy: ($, { id, path }) =>
			$.run(
				CopyScreenshot.make({ path }).pipe(
					Command.match({ onSuccess: () => Message.Copied({ id }), onFailure: failedAction }),
				),
			),
		Copied: ($, { id }) =>
			$.evolve({ copied: id }).run(
				Wait.make({ id, millis: 2000 }).pipe(
					Command.map((forgotten) => Message.ForgotCopied({ id: forgotten })),
				),
			),
		ForgotCopied: ($, { id }) => ($.model.copied === id ? $.evolve({ copied: null }) : $.model),
		ClickedReveal: ($, { path }) =>
			$.run(
				RevealScreenshot.make({ path }).pipe(
					Command.match({ onSuccess: () => Message.FinishedAction(), onFailure: failedAction }),
				),
			),
		ToggledMenu: ($, { id, open }) =>
			open ? $.evolve({ menu: id }) : $.model.menu === id ? $.evolve({ menu: null }) : $.model,
		ClickedDelete: ($, { ids }) => $.evolve({ deleting: ids }),
		CancelledDelete: ($) => $.evolve({ deleting: null }),
		ConfirmedDelete: ($) => {
			const ids = $.model.deleting ?? []
			const keys = valueOf($.queries.screenshots)
				.filter((shot) => ids.includes(shot.id))
				.map(keyOf)
			const closed = $.evolve({ deleting: null })
			return keys.length === 0
				? closed
				: closed.run(change({ _tag: 'Delete', keys }, Message.Deleted({ ids })))
		},
		Deleted: ($, { ids }) => {
			const { viewing } = $.model
			const viewed = viewing !== null && ids.includes(viewing)
			return $.evolve({
				selected: $.model.selected.filter((id) => !ids.includes(id)),
				...(viewed ? viewerOn(null) : {}),
			}).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title:
							ids.length === 1
								? $.reads.intl.formatMessage(messages.deleteSuccess)
								: $.reads.intl.formatMessage(messages.bulkDeleteSuccess, { count: ids.length }),
						type: 'success',
					},
				}),
			)
		},
		ToggledSelected: ($, { id }) => $.evolve({ selected: toggled($.model.selected, id) }),
		ClearedSelection: ($) => $.evolve({ selected: [] }),
		ClickedExport: ($) => {
			const { formatMessage } = $.reads.intl
			const shots = picks($)
			const [first] = shots
			if (first === undefined) return $.model
			return $.run(
				ExportScreenshots.make({
					keys: shots.map(keyOf),
					fileName:
						$.props.instanceId === null
							? formatMessage(messages.globalExportFilename)
							: formatMessage(messages.instanceExportFilename, {
									instance: first.instanceName.replace(/[\\/:*?"<>|]/g, '-'),
								}),
					filterName: formatMessage(messages.zipArchive),
				}).pipe(
					Command.match({ onSuccess: () => Message.FinishedAction(), onFailure: failedAction }),
				),
			)
		},
		Dropped: ($, { ids, section }) => {
			const target = screenshotSections(valueOf($.queries.screenshots), {
				...viewOf($.model.view, $.queries.view),
				search: '',
				groups: valueOf($.queries.groups),
				renaming: null,
				now: now(),
			}).find((each) => each.key === section)?.title
			if (target?._tag === 'Group')
				return $.run(
					change(
						{ _tag: 'SetGroup', screenshotIds: ids, groupId: target.group?.id ?? null },
						Message.Regrouped(),
					),
				)
			if (target?._tag !== 'Instance') return $.model
			const keys = valueOf($.queries.screenshots)
				.filter((shot) => ids.includes(shot.id))
				.map(keyOf)
			return $.run(
				change({ _tag: 'Move', keys, targetInstanceId: target.instanceId }, Message.Regrouped()),
			)
		},
		ClickedUngroup: ($) =>
			$.run(
				change(
					{
						_tag: 'SetGroup',
						screenshotIds: picks($)
							.filter((shot) => shot.groupId !== null)
							.map((shot) => shot.id),
						groupId: null,
					},
					Message.Regrouped(),
				),
			),
		Regrouped: ($) => $.evolve({ selected: [] }),
		ClickedNewGroup: ($) => {
			const nameOf = (number: number) =>
				$.reads.intl.formatMessage(groupingMessages.defaultName, { number })
			return $.run(
				CreateScreenshotGroup.make({
					name: nameOf(nextGroupNumber(valueOf($.queries.groups), nameOf)),
					screenshotIds: picks($).map((shot) => shot.id),
				}).pipe(
					Command.match({
						onSuccess: (id) => Message.CreatedGroup({ id }),
						onFailure: failedAction,
					}),
				),
			)
		},
		CreatedGroup: ($, { id }) => {
			const view = { ...viewOf($.model.view, $.queries.view), groupBy: 'custom' as const }
			return $.evolve({ view, renaming: id, selected: [] }).run(
				SaveScreenshotsView.make({ page: pageOf($.props), view }),
			)
		},
		ChangedRenaming: ($, { id, renaming }) =>
			renaming
				? $.evolve({ renaming: id })
				: $.model.renaming === id
					? $.evolve({ renaming: null })
					: $.model,
		RenamedGroup: ($, { id, name }) => $.run(change({ _tag: 'RenameGroup', id, name })),
		// A group can hold another instance's screenshots, which its own tab doesn't show.
		ClickedDeleteGroup: ($, { id }) =>
			valueOf($.queries.screenshots).some((shot) => shot.groupId === id)
				? $.evolve({ deletingGroup: id })
				: $.run(change({ _tag: 'DeleteGroup', id })),
		CancelledDeleteGroup: ($) => $.evolve({ deletingGroup: null }),
		ConfirmedDeleteGroup: ($) => {
			const id = $.model.deletingGroup
			const closed = $.evolve({ deletingGroup: null })
			return id === null ? closed : closed.run(change({ _tag: 'DeleteGroup', id }))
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
		const { intl } = h.reads
		const t = intl.formatMessage
		const { screenshots, groups, instances, view: kept } = h.queries
		const everyInstance = h.props.instanceId === null
		const all = ownShots(h.props, screenshots)
		const view = viewOf(model.view, kept)
		const { groupBy } = view
		const loading =
			AsyncResult.isInitial(screenshots) ||
			AsyncResult.isInitial(kept) ||
			(groupBy === 'custom' && AsyncResult.isInitial(groups))
		const failure = AsyncResult.isFailure(screenshots)
			? screenshots
			: groupBy === 'custom' && AsyncResult.isFailure(groups)
				? groups
				: null
		const sections = screenshotSections(all, {
			...view,
			search: model.search,
			groups: valueOf(groups),
			renaming: model.renaming,
			now: now(),
		})
		const shown = sections.flatMap((section) => section.screenshots)
		const viewed =
			shown.find((shot) => shot.id === model.viewing) ??
			shown.find((shot) => shot.id === model.savedFrom)
		const selected = all.filter((shot) => model.selected.includes(shot.id))
		const busy =
			h.isRunning(ChangeScreenshots) ||
			h.isRunning(CreateScreenshotGroup) ||
			h.isRunning(ExportScreenshots)
		const deleting = model.deleting ?? []
		return h.div
			.class(
				'flex h-full w-full flex-col gap-4',
				!loading && all.length === 0 && 'justify-center pb-[20vh]',
			)
			.children(
				!loading &&
					all.length > 0 &&
					toolbar(h, intl, { ...model, view, everyInstance, count: all.length }),
				ReadyTransition(h, {
					key: 'ready',
					pending: loading,
					content:
						failure !== null
							? empty(h, ImageOffIcon, t(messages.errorHeading), causeMessage(failure.cause), [
									Button(h, { type: 'outlined' })
										.on('click', Message.ClickedRetry())
										.children(t(commonMessages.retryButton)),
								])
							: all.length === 0
								? empty(h, CameraIcon, t(messages.emptyHeading), t(messages.emptyDescription))
								: shown.length === 0 && !sections.some(isRenamed(model.renaming))
									? empty(
											h,
											FilterXIcon,
											t(messages.noResultsHeading),
											t(messages.noResultsDescription),
										)
									: sectionList(h, intl, sections, {
											view,
											everyInstance,
											searching: model.search.trim() !== '',
											selected,
											renaming: model.renaming,
											menu: model.menu,
											copied: model.copied,
											highlighted: model.highlighted,
											loaded: model.loaded,
											instances: valueOf(instances),
											icons: new Map(
												h.queries.icons.flatMap(({ args, result }) =>
													AsyncResult.isSuccess(result) ? [[args.path, result.value]] : [],
												),
											),
										}),
				}),
				selected.length > 0 && selectionBar(h, intl, selected, busy),
				ImageViewerEditor(h, {
					key: 'viewer',
					props: {
						items: shown.map((shot) => viewerItem(intl, shot, everyInstance)),
						activeId: viewed?.id ?? model.viewing,
						editing: model.editing,
						saving: h.isRunning(SaveEditedScreenshot),
					},
					onEmit: {
						Show: ({ id }) => Message.ShowedInViewer({ id }),
						Hide: () => Message.ClosedViewer(),
						RequestedEdit: () =>
							viewed === undefined
								? undefined
								: Message.ClickedEdit({ id: viewed.id, fromCard: false }),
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
						title: t(deleting.length > 1 ? messages.bulkDeleteTitle : messages.deleteTitle),
						description:
							deleting.length > 1
								? t(messages.bulkDeleteDescription, { count: deleting.length })
								: t(messages.deleteDescription, {
										name: all.find((shot) => shot.id === deleting[0])?.fileName ?? '',
									}),
						proceedLabel: t(commonMessages.deleteLabel),
						danger: true,
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDelete(),
						Hide: () => Message.CancelledDelete(),
						AfterHide: () => undefined,
					},
				}),
				ConfirmModal(h, {
					key: 'delete-group',
					props: {
						open: model.deletingGroup !== null,
						title: t(groupingMessages.deleteGroup),
						description: t(messages.deleteGroupDescription),
						proceedLabel: t(commonMessages.deleteLabel),
						danger: true,
						markdown: false,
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

/** The viewer on `id`, or closed, out of editing. */
const viewerOn = (id: string | null) => ({
	viewing: id,
	editing: false,
	closeAfterEditing: false,
	savedFrom: null,
})

/** Now, in this computer's time zone. */
const now = () =>
	DateTime.makeZonedUnsafe(DateTime.nowUnsafe(), { timeZone: DateTime.zoneMakeLocal() })

const toggled = (ids: ReadonlyArray<string>, id: string) =>
	ids.includes(id) ? ids.filter((each) => each !== id) : [...ids, id]

const isRenamed =
	(renaming: string | null) =>
	({ title }: ScreenshotSection) =>
		renaming !== null && title._tag === 'Group' && title.group?.id === renaming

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
				.children(icon(h).class(isCopied && key === 'copy' && 'text-green')),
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
			Message.ClickedDelete({ ids: [shot.id] }),
		),
	]
}

const empty = (
	h: Html.H<Message>,
	icon: Icon,
	heading: string,
	description: string,
	actions?: View.Children<Message, never>,
) =>
	h.div
		.key('empty')
		.class('flex items-center justify-center')
		.children(EmptyState(h, { icon, heading, description, actions }))

const toolbar = (
	h: H,
	intl: VIntl,
	{
		search,
		view,
		everyInstance,
		count,
	}: {
		readonly search: string
		readonly view: ScreenshotsView
		readonly everyInstance: boolean
		readonly count: number
	},
) => {
	const t = intl.formatMessage
	return h.div.class('flex flex-col gap-4').children(
		h.div.class('flex flex-wrap items-center justify-between gap-2').children(
			everyInstance &&
				h.h1.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.heading)),
			Button(h, { type: 'outlined', size: 'lg' })
				.class('ml-auto', everyInstance && '-my-1')
				.on('click', Message.ClickedNewGroup())
				.children(SquarePlusIcon(h).attr('aria-hidden', 'true'), t(groupingMessages.newGroup)),
		),
		ListToolbar(h, {
			key: 'toolbar',
			intl,
			search: {
				value: search,
				onInput: (search) => Message.ChangedSearch({ search }),
				label: t(messages.searchLabel),
				placeholder: t(messages.searchPlaceholder, { count }),
			},
			controls: [
				SortMenu(h, {
					intl,
					key: 'sort',
					fields: [
						{ value: 'date', label: t(messages.sortDate), kind: 'date' },
						{ value: 'name', label: t(messages.sortName), kind: 'alphabetical' },
					],
					value: view.sort,
					onSort: (sort) => Message.PickedSort({ sort }),
				}),
				GroupMenu(h, {
					intl,
					key: 'group-by',
					value: view.groupBy,
					options: ScreenshotGroupBy.literals
						.filter((groupBy) => groupBy !== 'instance' || everyInstance)
						.map((groupBy) => ({ value: groupBy, label: t(groupByLabels[groupBy]) })),
					onSelect: (groupBy) => Message.PickedGroupBy({ groupBy }),
				}),
			],
		}),
	)
}

const sectionName = (intl: VIntl, title: SectionTitle) => {
	switch (title._tag) {
		case 'All':
			return intl.formatMessage(messages.all)
		case 'Group':
			return title.group?.name ?? intl.formatMessage(groupingMessages.ungrouped)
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

/** What the sections and their cards draw from, the same for all of them. */
interface ListState {
	readonly view: ScreenshotsView
	readonly everyInstance: boolean
	readonly searching: boolean
	readonly selected: ReadonlyArray<ShownScreenshot>
	readonly renaming: string | null
	readonly menu: string | null
	readonly copied: string | null
	readonly highlighted: string | null
	readonly loaded: ReadonlyArray<string>
	readonly instances: ReadonlyArray<Instance>
	/** The icons of the instances, by where each file is. */
	readonly icons: ReadonlyMap<string, string>
}

/** The sections. Custom groups and instances take screenshots dragged from another. */
const sectionList = (
	h: H,
	intl: VIntl,
	sections: ReadonlyArray<ScreenshotSection<ShownScreenshot>>,
	state: ListState,
) => {
	const { groupBy } = state.view
	return GroupedRows(h, {
		key: 'sections',
		props: {
			groups: sections.map(({ key, screenshots }) => ({
				id: key,
				rows: screenshots.map((shot) => shot.id),
			})),
			selected: state.selected.map((shot) => shot.id),
			disabled: groupBy !== 'custom' && groupBy !== 'instance',
		},
		onEmit: { Moved: ({ ids, group }) => Message.Dropped({ ids, section: group }) },
		view: (rows) =>
			h.div.class('w-full').children(
				sections.map((section) =>
					sectionView(h, intl, section, state, {
						takes: rows.over === section.key,
						target: (area) => rows.group(area, section.key),
						card: (shot) =>
							card(h, intl, shot, state, {
								dragged: rows.dragging.includes(shot.id),
								draggable: (element) => rows.row(element, shot.id),
							}),
					}),
				),
				rows.preview(h.div.key('preview')).children(
					rows.held !== null &&
						DragPreviewStack(h, {
							held: rows.held,
							count: rows.dragging.length,
							rounded: 'rounded-xl',
							draw: (id) =>
								h.div
									.class(
										'relative border border-solid aspect-video w-full overflow-hidden rounded-xl border-surface-5 bg-surface-2 opacity-90 shadow-lg',
									)
									.children(
										h.img
											.attrs({
												src: sections
													.flatMap(({ screenshots }) => screenshots)
													.find((shot) => shot.id === id)?.url,
												alt: '',
											})
											.class('h-full w-full object-cover'),
									),
						}),
				),
			),
	})
}

const sectionView = (
	h: H,
	intl: VIntl,
	{ key, title, screenshots }: ScreenshotSection<ShownScreenshot>,
	{ view, searching, renaming, highlighted }: ListState,
	{
		takes,
		target,
		card,
	}: {
		/** The screenshots held over the section would move to it. */
		readonly takes: boolean
		/** Lets screenshots be dropped on `area`. */
		readonly target: (area: ReturnType<H['div']['key']>) => ReturnType<H['div']['key']>
		readonly card: (shot: ShownScreenshot) => View.Content<Message, never>
	},
) => {
	const headed = title._tag !== 'All'
	const collapsed =
		headed &&
		!searching &&
		view.collapsed.includes(key) &&
		!screenshots.some((shot) => shot.id === highlighted)
	const group = title._tag === 'Group' ? title.group : null
	return target(h.div.key(key))
		.class('relative select-none pb-3')
		.children(
			DropOutline(h, {
				key: `takes:${key}`,
				shown: takes,
				rested: collapsed ? Message.ToggledSection({ key }) : undefined,
			}),
			headed &&
				h.div
					.class('flex h-10 items-center border-0 border-b border-solid border-surface-5')
					.children(
						GroupHeader(h, {
							key: `header:${key}`,
							props: {
								name: sectionName(intl, title),
								count: screenshots.length,
								collapsed,
								foldByName: true,
								...(group === null
									? {}
									: {
											editable: true,
											renaming: renaming === group.id,
											maxNameLength: MAX_GROUP_NAME_LENGTH,
										}),
							},
							onEmit: {
								Toggled: () => Message.ToggledSection({ key }),
								Renamed: ({ name }) =>
									group === null ? undefined : Message.RenamedGroup({ id: group.id, name }),
								RefusedName: () => undefined,
								Renaming: ({ renaming }) =>
									group === null ? undefined : Message.ChangedRenaming({ id: group.id, renaming }),
								MovedUp: () => undefined,
								MovedDown: () => undefined,
								RequestedDelete: () =>
									group === null ? undefined : Message.ClickedDeleteGroup({ id: group.id }),
							},
						}),
					),
			Collapsible(h, {
				key: `cards:${key}`,
				props: { collapsed, overflowVisible: true, unmountFolded: true },
				slots: {
					body: h.div
						.class(
							'grid min-h-[45px] w-full grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4',
							headed && 'mt-2.5',
						)
						.children(
							screenshots.length === 0
								? h.p
										.class('col-span-full m-0 pl-0.5 pt-1 text-base text-secondary opacity-80')
										.children(intl.formatMessage(messages.emptyGroup))
								: screenshots.map(card),
						),
				},
			}),
		)
}

/**
 * A screenshot's card. A click opens it, or selects it with Shift or while others are. What can be
 * done to it shows over it while hovered, and all of it in its right-click menu.
 */
const card = (
	h: H,
	intl: VIntl,
	shot: ShownScreenshot,
	{
		view,
		everyInstance,
		selected: selection,
		menu,
		copied,
		highlighted,
		loaded,
		instances,
		icons,
	}: ListState,
	{
		dragged,
		draggable,
	}: {
		readonly dragged: boolean
		readonly draggable: <B extends View.PartTarget<'div'>>(element: B) => ReturnType<B['attr']>
	},
) => {
	const t = intl.formatMessage
	const selected = selection.includes(shot)
	const selecting = selection.length > 0
	const showInstance = everyInstance && view.groupBy !== 'instance'
	const canDrag = view.groupBy === 'custom' || view.groupBy === 'instance'
	const isCopied = copied === shot.id
	const contextMenu = `card:${shot.id}`
	const moreMenu = `more:${shot.id}`
	const edit = Message.ClickedEdit({ id: shot.id, fromCard: true })
	const copy = Message.ClickedCopy({ id: shot.id, path: shot.path })
	const iconPath = instances.find((each) => each.id === shot.instanceId)?.iconPath
	const more: ReadonlyArray<ActionMenuOption<Message>> = [
		{
			id: 'open',
			label: t(messages.showInFolder),
			icon: FolderOpenIcon,
			onPick: Message.ClickedReveal({ path: shot.path }),
		},
		{
			id: 'go-to-instance',
			label: t(messages.goToInstance),
			leading: Avatar(h, {
				key: `icon:${shot.id}`,
				props: {
					src: icons.get(iconPath ?? '') ?? null,
					alt: shot.instanceName,
					size: '1rem',
					tintBy: shot.instanceId,
					padTransparentCorners: true,
					noShadow: true,
					class: 'shrink-0',
				},
			}),
			href: AppRoute.InstanceContent.href({ params: { id: shot.instanceId } }),
		},
		{
			id: 'delete',
			label: t(commonMessages.deleteLabel),
			icon: TrashIcon,
			danger: true,
			divided: true,
			onPick: Message.ClickedDelete({ ids: [shot.id] }),
		},
	]
	const overlayButton = (label: string) =>
		IconButton(h, { label, type: 'quiet' }).class('bg-surface-2 text-contrast hover:bg-surface-3')
	const selectLabel = t(selected ? messages.deselect : messages.select, { name: shot.fileName })
	const activate = (shift: boolean) => Message.ClickedCard({ id: shot.id, shift })
	const face = h.div
		.attrs({
			role: 'button',
			tabindex: '0',
			'aria-label': selecting ? selectLabel : shot.fileName,
			...(selecting ? { 'aria-pressed': selected ? 'true' : 'false' } : {}),
		})
		.class(
			'group relative border border-solid isolate aspect-video min-w-0 cursor-pointer overflow-hidden rounded-xl border-surface-5 bg-surface-2 p-0 text-left shadow-sm transition-[filter] hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand',
			selected && '!border-contrast brightness-110',
			highlighted === shot.id && '!border-brand ring-2 ring-brand',
			dragged && 'opacity-50',
			canDrag && 'cursor-grab active:cursor-grabbing',
		)
		.on('click', ({ shift }) => activate(shift))
		.on(
			'keydown',
			({ key, shift }) => (key === 'Enter' || key === ' ' ? activate(shift) : undefined),
			{
				preventDefault: true,
			},
		)
	return ActionMenu(h, {
		key: contextMenu,
		label: t(commonMessages.actionsLabel),
		open: menu === contextMenu,
		onOpenChange: (open) => Message.ToggledMenu({ id: contextMenu, open }),
		atPointer: true,
		options: [
			{ id: 'edit', label: t(messages.edit), icon: EditIcon, onPick: edit },
			{ id: 'copy', label: t(messages.copy), icon: ClipboardCopyIcon, onPick: copy },
			...more,
		],
		view: ({ context }) =>
			draggable(context(face)).children(
				highlighted === shot.id && h.span.key('reveal').class('hidden').onMount(RevealCard({})),
				h.button
					.attrs({
						type: 'button',
						'aria-pressed': selected ? 'true' : 'false',
						'aria-label': selectLabel,
					})
					.class(
						'group/selection absolute right-0.5 top-0 z-[3] flex size-[50px] cursor-pointer items-start justify-center border-0 bg-transparent p-0 pt-4',
					)
					.on('click', Message.ToggledSelected({ id: shot.id }))
					// Enter here must not reach the card too.
					.on('keydown', () => undefined)
					.children(
						h.span
							.class(
								'relative flex size-6 items-center justify-center rounded-full transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-within:opacity-100 group-hover/selection:brightness-125',
								selected
									? 'bg-contrast opacity-100'
									: 'border-2 border-solid border-primary bg-transparent opacity-0',
							)
							.children(selected && CheckIcon(h).class('size-4 invert [stroke-width:3]')),
					),
				h.img
					.attrs({
						src: shot.url,
						alt: shot.fileName,
						loading: 'lazy',
						decoding: 'async',
						draggable: 'false',
					})
					.class(
						'absolute inset-0 z-[1] h-full w-full object-cover transition-opacity duration-[350ms] ease-in-out',
						!loaded.includes(shot.id) && 'opacity-0',
					)
					.on('load', Message.LoadedImage({ id: shot.id })),
				h.div
					.attr('aria-hidden', 'true')
					.class('pointer-events-none absolute inset-0 bg-button-bg'),
				h.div
					.class(
						'absolute inset-x-0 bottom-0 z-[2] flex items-end justify-between gap-2 bg-gradient-to-t from-surface-1 to-transparent p-3 pt-[120px] text-contrast opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100',
					)
					.children(
						h.div.class('min-w-0').children(
							Tooltip(h, {
								key: `name:${shot.id}`,
								text: shot.fileName,
								trigger: h.a.class('block truncate text-sm font-semibold').children(shot.fileName),
							}),
							h.div.class('truncate text-xs text-secondary').children(
								showInstance
									? shot.instanceName
									: formatDateTime(intl, DateTime.toEpochMillis(shot.createdAt), {
											dateStyle: 'medium',
											timeStyle: 'short',
										}),
							),
						),
						// The host gives a click only to the innermost handler, so one here never opens the card.
						!selecting &&
							h.div
								.class(
									'flex shrink-0 translate-y-1 gap-1 opacity-0 transition group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100',
								)
								.on('click', () => undefined)
								.on('keydown', () => undefined)
								.children(
									Tooltip(h, {
										key: `edit:${shot.id}`,
										text: t(messages.edit),
										trigger: overlayButton(t(messages.edit))
											.on('click', edit)
											.children(EditIcon(h)),
									}),
									Tooltip(h, {
										key: `copy:${shot.id}`,
										text: t(isCopied ? messages.copied : messages.copy),
										trigger: overlayButton(t(isCopied ? messages.copied : messages.copy))
											.on('click', copy)
											.children(isCopied ? CheckIcon(h).class('text-green') : ClipboardCopyIcon(h)),
									}),
									ActionMenu(h, {
										key: moreMenu,
										label: t(commonMessages.actionsLabel),
										open: menu === moreMenu,
										onOpenChange: (open) => Message.ToggledMenu({ id: moreMenu, open }),
										options: more,
										view: ({ button }) =>
											Tooltip(h, {
												key: `more:${shot.id}`,
												text: t(messages.moreActions),
												trigger: button(overlayButton(t(messages.moreActions))).children(
													MoreHorizontalIcon(h),
												),
											}),
									}),
								),
					),
			),
	})
}

/** What can be done to the selected screenshots. */
const selectionBar = (
	h: H,
	intl: VIntl,
	selected: ReadonlyArray<ShownScreenshot>,
	disabled: boolean,
) => {
	const t = intl.formatMessage
	return FloatingActionBar(h, {
		intl,
		label: t(messages.selectionAriaLabel),
		count: selected.length,
		onClear: Message.ClearedSelection(),
		clearDisabled: disabled,
		actions: [
			Tooltip(h, {
				key: 'group',
				text: t(groupingMessages.group),
				trigger: FloatingActionBarButton(h, {
					label: t(groupingMessages.group),
					icon: SquarePlusIcon,
					disabled,
				}).on('click', Message.ClickedNewGroup()),
			}),
			selected.some((shot) => shot.groupId !== null) &&
				Tooltip(h, {
					key: 'ungroup',
					text: t(groupingMessages.ungroup),
					trigger: FloatingActionBarButton(h, {
						label: t(groupingMessages.ungroup),
						icon: MinusIcon,
						disabled,
					}).on('click', Message.ClickedUngroup()),
				}),
			Tooltip(h, {
				key: 'export',
				text: t(messages.exportZip),
				trigger: FloatingActionBarButton(h, {
					label: t(messages.exportZip),
					icon: FileArchiveIcon,
					disabled,
				}).on('click', Message.ClickedExport()),
			}),
			FloatingActionBarDivider(h),
			Tooltip(h, {
				key: 'delete',
				text: t(commonMessages.deleteLabel),
				trigger: FloatingActionBarButton(h, {
					label: t(commonMessages.deleteLabel),
					icon: TrashIcon,
					color: 'red',
					interaction: 'filled',
					disabled,
				}).on('click', Message.ClickedDelete({ ids: selected.map((shot) => shot.id) })),
			}),
		],
	})
}

export const Screenshots = ScreenshotsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			ShownScreenshots.layer,
			LocalInstances.layer,
			FileUrl.layer,
			ScreenshotGroups.layer,
			KeptScreenshotsView.layer,
			SaveScreenshotsView.layer,
			RevealScreenshot.layer,
			CopyScreenshot.layer,
			Wait.layer,
			RetryScreenshots.layer,
			SaveEditedScreenshot.layer,
			CreateScreenshotGroup.layer,
			ChangeScreenshots.layer,
			ExportScreenshots.layer,
		),
	),
)
