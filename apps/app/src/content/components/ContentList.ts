import type { Instance, WorkflowRun } from '@amberite/contracts/engine'
import type { Project, TeamMember, Version } from '@amberite/contracts/modrinth'
import {
	InstanceContent,
	InstanceInfo,
	LinkedModpack,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { GetProject, GetTeamMembers, GetVersion } from '@amberite/client-runtime/queries/modrinth'
import { Workflows } from '@amberite/client-runtime/queries/workflows'
import { Where } from '@amberite/client-runtime/instances'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { DropdownFilterBar } from '@amberite/ui/components/base/DropdownFilterBar'
import { FilterPills } from '@amberite/ui/components/base/FilterPills'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import {
	commonMessages,
	commonProjectTypeCategoryMessages,
	formatContentTypeSentence,
} from '@amberite/ui/utils/common-messages'
import ArrowDownAZIcon from '@modrinth/assets/icons/arrow-down-a-z.svg?view'
import ArrowUpZAIcon from '@modrinth/assets/icons/arrow-up-z-a.svg?view'
import ClockArrowDownIcon from '@modrinth/assets/icons/clock-arrow-down.svg?view'
import ClockArrowUpIcon from '@modrinth/assets/icons/clock-arrow-up.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import PowerIcon from '@modrinth/assets/icons/power.svg?view'
import PowerOffIcon from '@modrinth/assets/icons/power-off.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { causeMessage } from '../../causeMessage.ts'
import { AppRoute } from '../../routes.ts'
import {
	applyFilters,
	applyMetadata,
	ContentSort,
	type ContentEntry,
	filterOptions,
	heldFile,
	type MetadataKey,
	metadataOptions,
	type Names,
	pickFilters,
	projectIds,
	sortEntries,
	toEntry,
	versionIds,
} from '../content.ts'
import { engines, onEngine } from '../engineCall.ts'
import { upload } from '../upload.ts'
import { CONTENT_COLUMNS, ContentRow, WIDE_ONLY } from './ContentRow.ts'
import { LoadFailed } from './LoadFailed.ts'
import { LinkedModpackCard } from './LinkedModpackCard.ts'
import { SwitchTarget, SwitchVersionModal } from './SwitchVersionModal.ts'
import { UpdateAllModal, UpdateItem } from './UpdateAllModal.ts'

const messages = defineMessages({
	failedToLoad: {
		id: 'content.page-layout.failed-to-load',
		defaultMessage: 'Failed to load content',
	},
	loading: { id: 'content.page-layout.loading', defaultMessage: 'Loading content...' },
	additionalContent: {
		id: 'content.page-layout.additional-content',
		defaultMessage: 'Additional content',
	},
	searchPlaceholder: {
		id: 'content.page-layout.search-placeholder',
		defaultMessage: 'Search {count, number} {contentType}...',
	},
	browseContent: { id: 'content.page-layout.browse-content', defaultMessage: 'Browse content' },
	uploadFiles: { id: 'content.page-layout.upload-files', defaultMessage: 'Upload files' },
	updateAll: { id: 'content.page-layout.update-all', defaultMessage: 'Update all' },
	filter: { id: 'content.page-layout.filter.add', defaultMessage: 'Filter' },
	environment: { id: 'content.metadata-filter.environment', defaultMessage: 'Environment' },
	clientOnly: {
		id: 'project.settings.environment.client_only.title',
		defaultMessage: 'Client-side only',
	},
	serverOnly: {
		id: 'project.settings.environment.server_only.title',
		defaultMessage: 'Server-side only',
	},
	clientAndServer: {
		id: 'project.settings.environment.client_and_server.title',
		defaultMessage: 'Client and server',
	},
	singleplayerOnly: {
		id: 'project.settings.environment.singleplayer.title',
		defaultMessage: 'Singleplayer only',
	},
	updateAvailable: {
		id: 'content.metadata-filter.update.available',
		defaultMessage: 'Update available',
	},
	openSource: { id: 'content.metadata-filter.open-source', defaultMessage: 'Open source' },
	external: { id: 'content.metadata-filter.source.external', defaultMessage: 'External' },
	noContentFound: {
		id: 'content.page-layout.no-content-found',
		defaultMessage: 'No content found.',
	},
	noExtraContentInstalled: {
		id: 'content.page-layout.empty.no-extra-content-installed',
		defaultMessage: 'No extra content installed',
	},
	noContentInstalled: {
		id: 'content.page-layout.empty.no-content-installed',
		defaultMessage: 'No content installed',
	},
	emptyModpackHint: {
		id: 'content.page-layout.empty.modpack-hint',
		defaultMessage: 'Add additional content on top of this modpack',
	},
	emptyHint: {
		id: 'content.page-layout.empty.hint',
		defaultMessage: 'Browse or upload {contentType} to get started',
	},
	selectedCount: {
		id: 'content.selection-bar.selected-count-simple',
		defaultMessage: '{count, number} selected',
	},
	enabled: { id: 'content.filter.enabled', defaultMessage: 'Enabled' },
	disabled: { id: 'content.filter.disabled', defaultMessage: 'Disabled' },
	sortBy: { id: 'content.page-layout.sort.label', defaultMessage: 'Sort by {mode}' },
	sortAscending: {
		id: 'content.page-layout.sort.alphabetical-ascending',
		defaultMessage: 'Name (A-Z)',
	},
	sortDescending: {
		id: 'content.page-layout.sort.alphabetical-descending',
		defaultMessage: 'Name (Z-A)',
	},
	sortNewest: { id: 'content.page-layout.sort.date-added-newest', defaultMessage: 'Newest first' },
	sortOldest: { id: 'content.page-layout.sort.date-added-oldest', defaultMessage: 'Oldest first' },
	project: { id: 'content.card-table.project', defaultMessage: 'Project' },
	version: { id: 'content.card-table.version', defaultMessage: 'Version' },
	actions: { id: 'content.card-table.actions', defaultMessage: 'Actions' },
	deleteTitle: {
		id: 'content.confirm-deletion.title',
		defaultMessage: 'Delete {count, plural, one {# project} other {# projects}}?',
	},
	deleteDescription: {
		id: 'content.confirm-deletion.description',
		defaultMessage: 'This removes the files from the instance. It cannot be undone.',
	},
	uploaded: {
		id: 'app.instance.mods.projects-were-added',
		defaultMessage: '{count} projects were added',
	},
	changeFailed: {
		id: 'content.page-layout.change-failed',
		defaultMessage: 'Could not change content',
	},
	readOnly: { id: 'content.read-only.header', defaultMessage: 'Content cannot be changed' },
	quarantined: {
		id: 'content.read-only.quarantined',
		defaultMessage: 'This instance is quarantined, so its content cannot be changed.',
	},
	installing: {
		id: 'content.read-only.installing',
		defaultMessage: 'Content cannot be changed while the instance is installing or updating.',
	},
	managed: {
		id: 'content.read-only.managed',
		defaultMessage:
			'Content from the shared instance is managed by its owner. You can still add your own on top.',
	},
})

/** Content a shared instance's member cannot change, as the engine refuses it. */
const MANAGED_SOURCES: ReadonlyArray<string> = [
	'shared_instance',
	'modrinth_modpack',
	'imported_modpack',
]

const SORT_LABELS = {
	'alphabetical-asc': messages.sortAscending,
	'alphabetical-desc': messages.sortDescending,
	newest: messages.sortNewest,
	oldest: messages.sortOldest,
} as const

const SORT_ICONS = {
	'alphabetical-asc': ArrowDownAZIcon,
	'alphabetical-desc': ArrowUpZAIcon,
	newest: ClockArrowDownIcon,
	oldest: ClockArrowUpIcon,
} as const

/** A change the list makes to some of its files. */
const ContentChange = Schema.Literals([
	'enable',
	'disable',
	'remove',
	'update',
	'freeze',
	'unfreeze',
])

const ContentListMessage = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	ChangedMetadata: { key: Schema.String, values: Schema.Array(Schema.String) },
	ClearedMetadata: {},
	ChangedFilters: { filters: Schema.Array(Schema.String) },
	PickedSort: { sort: Schema.Literals(ContentSort) },
	ToggledSort: { open: Schema.Boolean },
	ClickedChange: { paths: Schema.Array(Schema.String), change: ContentChange },
	ClickedRemove: { paths: Schema.Array(Schema.String) },
	ConfirmedRemove: {},
	ClosedRemove: {},
	SelectedRow: { path: Schema.String, selected: Schema.Boolean },
	SelectedAll: { paths: Schema.Array(Schema.String) },
	ClearedSelection: {},
	ClickedCopyLink: { url: Schema.String },
	ClickedRefresh: {},
	ClickedUpdateAll: { items: Schema.Array(UpdateItem) },
	ClosedUpdateAll: {},
	ClickedSwitchVersion: { target: SwitchTarget },
	ClosedSwitchVersion: {},
	ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
	FinishedChange: { paths: Schema.Array(Schema.String) },
	FailedChange: { paths: Schema.Array(Schema.String), reason: Schema.String },
	FileInUse: { paths: Schema.Array(Schema.String), path: Schema.String },
	FinishedUpload: { count: Schema.Number },
	FailedUpload: { reason: Schema.String },
	Ignored: {},
})
type ContentListMessage = typeof ContentListMessage.Type

const At = { where: Where, instanceId: Schema.String }

type Lookups<A> = ReadonlyArray<{
	readonly args: { readonly id: string }
	readonly result: AsyncResult.AsyncResult<A, unknown>
}>

const loaded = <A>(lookups: Lookups<A>) =>
	new Map(
		lookups.flatMap(({ args, result }) =>
			AsyncResult.isSuccess(result) ? [[args.id, result.value] as const] : [],
		),
	)

/** The Modrinth lookups the list has finished. */
const namesOf = (queries: {
	readonly projects: Lookups<Project>
	readonly versions: Lookups<Version>
	readonly teams: Lookups<ReadonlyArray<TeamMember>>
}): Names => ({
	projects: loaded(queries.projects),
	versions: loaded(queries.versions),
	teams: loaded(queries.teams),
})

/** Changes files of the list, one after another; the list's watch shows each as it lands. */
export class ChangeContent extends Command.Service<ChangeContent>()('content/ChangeContent', {
	args: { ...At, paths: Schema.Array(Schema.String), change: ContentChange },
	success: ContentListMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, paths, change }) =>
					onEngine(where, (engine) =>
						Effect.forEach(
							paths,
							(projectPath) =>
								Effect.gen(function* () {
									const file = { instanceId, projectPath }
									switch (change) {
										case 'enable':
										case 'disable':
											return yield* engine.ToggleProject({
												...file,
												desiredEnabled: change === 'enable',
											})
										case 'remove':
											return yield* engine.RemoveProject(file)
										case 'update':
											return yield* engine.UpdateProject(file)
										case 'freeze':
										case 'unfreeze':
											return yield* engine.SetProjectLocked({
												...file,
												locked: change === 'freeze',
											})
									}
								}),
							{ discard: true },
						),
					).pipe(
						Effect.as(ContentListMessage.FinishedChange({ paths })),
						Effect.catchTags({
							FileBusy: ({ path }) => Effect.succeed(ContentListMessage.FileInUse({ paths, path })),
						}),
						Effect.catchCause((cause) =>
							Effect.succeed(
								ContentListMessage.FailedChange({ paths, reason: causeMessage(cause) }),
							),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/** Asks Modrinth for newer versions of every file, which the list's watch then shows. */
export class RefreshUpdates extends Command.Service<RefreshUpdates>()('content/RefreshUpdates', {
	args: At,
	success: ContentListMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId }) =>
					onEngine(where, (engine) => engine.RefreshContentUpdates({ instanceId })).pipe(
						Effect.matchCause({
							onSuccess: () => ContentListMessage.FinishedChange({ paths: [] }),
							onFailure: (cause) =>
								ContentListMessage.FailedChange({ paths: [], reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Adds files the user picked or dropped, as content of the instance. */
class UploadContent extends Command.Service<UploadContent>()('content/UploadContent', {
	args: { ...At, files: Schema.Array(Schema.instanceOf(File)) },
	success: ContentListMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, files }) =>
					onEngine(where, (engine) =>
						upload(
							engine,
							instanceId,
							'content',
							files.map((file) => ({ path: file.name, file })),
						),
					).pipe(
						Effect.matchCause({
							onSuccess: () => ContentListMessage.FinishedUpload({ count: files.length }),
							onFailure: (cause) =>
								ContentListMessage.FailedUpload({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Copies a project's Modrinth link. */
const CopyLink = Command.make('content/CopyLink', { args: { url: Schema.String } }, ({ url }) =>
	Effect.promise(() => navigator.clipboard.writeText(url)).pipe(
		Effect.as(ContentListMessage.Ignored()),
	),
)

const ContentListModel = Schema.Struct({
	search: Schema.String,
	filters: Schema.Array(Schema.String),
	/** The Filter menu's picks, by category. */
	metadata: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	sort: Schema.Literals(ContentSort),
	sortOpen: Schema.Boolean,
	selected: Schema.Array(Schema.String),
	/** Files waiting for the user to confirm their removal. */
	removing: Schema.NullOr(Schema.Array(Schema.String)),
	/** Files a change is running on. */
	busy: Schema.Array(Schema.String),
	updatingAll: Schema.Boolean,
	/** What Update all lists, kept as it opened so a running update doesn't empty it. */
	updateItems: Schema.Array(UpdateItem),
	switching: Schema.NullOr(SwitchTarget),
})

const METADATA_TRIGGER =
	'!h-[34px] !rounded-xl !border !border-solid !border-surface-5 !bg-transparent !px-3 !text-sm !font-medium !text-primary !shadow-[0_1px_1.5px_rgba(0,0,0,0.15)] active:scale-[0.97] hover:!bg-surface-3 [&>svg]:!size-5'

/** The Filter menu's categories for `entries`, named. */
const metadataCategories = (entries: ReadonlyArray<ContentEntry>, intl: VIntl) => {
	const t = intl.formatMessage
	const named: Record<
		MetadataKey,
		{ label: string; direct: boolean; option: (value: string) => string }
	> = {
		environment: {
			label: t(messages.environment),
			direct: false,
			option: (value) =>
				t(
					value === 'client'
						? messages.clientOnly
						: value === 'server'
							? messages.serverOnly
							: value === 'singleplayer'
								? messages.singleplayerOnly
								: messages.clientAndServer,
				),
		},
		updates: {
			label: t(messages.updateAvailable),
			direct: true,
			option: () => t(messages.updateAvailable),
		},
		open_source: {
			label: t(messages.openSource),
			direct: true,
			option: () => t(messages.openSource),
		},
		external: { label: t(messages.external), direct: true, option: () => t(messages.external) },
	}
	return metadataOptions(entries).map(({ key, values }) => ({
		key,
		label: named[key].label,
		direct: named[key].direct,
		options: values.map((value) => ({ value, label: named[key].option(value) })),
	}))
}

/** What the engine refuses: a member's quarantined instance, or one an install is changing. */
const lockOf = (instance: Instance | null, runs: ReadonlyArray<WorkflowRun>, instanceId: string) =>
	instance?.contentLocked
		? messages.quarantined
		: runs.some((run) => run.instanceId === instanceId && run.status._tag === 'Running') ||
			  instance?.installStage === 'minecraftInstalling' ||
			  instance?.installStage === 'packInstalling'
			? messages.installing
			: null

const without = (paths: ReadonlyArray<string>, gone: ReadonlyArray<string>) =>
	paths.filter((path) => !gone.includes(path))

/**
 * An instance's content tab, wherever the instance lives: its linked modpack, then the files
 * outside it, with search, filters, selection and the changes each file takes. The instance page
 * and a server's page both draw it. `projectType` limits it to one kind, as the old
 * `/projects/:type` links did.
 */
const ContentListNoDeps = Html.component({
	name: 'ContentList',
	props: Schema.Struct({
		...At,
		projectType: Schema.optional(Schema.String),
	}),
	model: ContentListModel,
	message: ContentListMessage,
	reads: { intl: I18n },
	queries: {
		instance: {
			query: InstanceInfo,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		runs: { query: Workflows, args: ({ props }) => ({ where: props.where }) },
		content: {
			query: InstanceContent,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		linked: {
			query: LinkedModpack,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		projects: {
			queryMany: GetProject,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.content)
					? projectIds(queries.content.value).map((id) => ({ id }))
					: [],
		},
		versions: {
			queryMany: GetVersion,
			args: ({ queries }) =>
				AsyncResult.isSuccess(queries.content)
					? versionIds(queries.content.value).map((id) => ({ id }))
					: [],
		},
		teams: {
			queryMany: GetTeamMembers,
			args: ({ queries }) =>
				[
					...new Set(
						queries.projects.flatMap(({ result }) =>
							AsyncResult.isSuccess(result) ? [result.value.team] : [],
						),
					),
				].map((id) => ({ id })),
		},
	},
	// Bound so a run they start outlives a re-render that moves them, such as the lock appearing.
	children: ($) => {
		const { where, instanceId } = $.props
		const linked = AsyncResult.isSuccess($.queries.linked) ? $.queries.linked.value : null
		const readOnly =
			lockOf(
				AsyncResult.isSuccess($.queries.instance) ? $.queries.instance.value : null,
				AsyncResult.isSuccess($.queries.runs) ? $.queries.runs.value : [],
				instanceId,
			) !== null
		return {
			linkedCard:
				linked !== null &&
				Component.child(LinkedModpackCard, { props: { where, instanceId, linked, readOnly } }),
			updateAll: Component.child(UpdateAllModal, {
				props: { open: $.model.updatingAll, where, instanceId, items: $.model.updateItems },
				onEmit: { Closed: () => ContentListMessage.ClosedUpdateAll() },
			}),
			switchVersion: Component.child(SwitchVersionModal, {
				props: { where, instanceId, target: $.model.switching },
				onEmit: { Closed: () => ContentListMessage.ClosedSwitchVersion() },
			}),
		}
	},
}).make({
	init: ($) => ({
		search: '',
		filters: $.props.projectType === undefined ? [] : [$.props.projectType],
		metadata: {},
		sort: 'alphabetical-asc',
		sortOpen: false,
		selected: [],
		removing: null,
		busy: [],
		updatingAll: false,
		updateItems: [],
		switching: null,
	}),
	update: {
		UpdatedSearch: ($, { search }) => $.evolve({ search }),
		ChangedMetadata: ($, { key, values }) =>
			$.evolve({ metadata: (picked) => ({ ...picked, [key]: values }) }),
		ClearedMetadata: ($) => $.evolve({ metadata: {} }),
		ChangedFilters: ($, { filters }) =>
			$.evolve({ filters: (previous) => pickFilters(previous, filters) }),
		PickedSort: ($, { sort }) => $.evolve({ sort, sortOpen: false }),
		ToggledSort: ($, { open }) => $.evolve({ sortOpen: open }),
		ClickedChange: ($, { paths, change }) =>
			$.evolve({ busy: (busy) => [...busy, ...paths] }).run(
				ChangeContent.make({ where: $.props.where, instanceId: $.props.instanceId, paths, change }),
			),
		ClickedRemove: ($, { paths }) => $.evolve({ removing: paths }),
		ClosedRemove: ($) => $.evolve({ removing: null }),
		ConfirmedRemove: ($) => {
			const paths = $.model.removing ?? []
			return $.evolve({
				removing: null,
				busy: (busy) => [...busy, ...paths],
				selected: (selected) => without(selected, paths),
			}).run(
				ChangeContent.make({
					where: $.props.where,
					instanceId: $.props.instanceId,
					paths,
					change: 'remove',
				}),
			)
		},
		SelectedRow: ($, { path, selected }) =>
			$.evolve({
				selected: (paths) =>
					selected ? [...without(paths, [path]), path] : without(paths, [path]),
			}),
		SelectedAll: ($, { paths }) => $.evolve({ selected: paths }),
		ClearedSelection: ($) => $.evolve({ selected: [] }),
		ClickedCopyLink: ($, { url }) => $.run(CopyLink.make({ url })),
		ClickedRefresh: ($) =>
			$.run(RefreshUpdates.make({ where: $.props.where, instanceId: $.props.instanceId })),
		ClickedUpdateAll: ($, { items }) => $.evolve({ updatingAll: true, updateItems: items }),
		ClosedUpdateAll: ($) => $.evolve({ updatingAll: false }),
		ClickedSwitchVersion: ($, { target }) => $.evolve({ switching: target }),
		ClosedSwitchVersion: ($) => $.evolve({ switching: null }),
		ChoseFiles: ($, { files }) =>
			files.length === 0
				? $.model
				: $.run(
						UploadContent.make({ where: $.props.where, instanceId: $.props.instanceId, files }),
					),
		FinishedChange: ($, { paths }) => $.evolve({ busy: (busy) => without(busy, paths) }),
		FailedChange: ($, { paths, reason }) =>
			$.evolve({ busy: (busy) => without(busy, paths) }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.changeFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		FileInUse: ($, { paths, path }) => {
			const row = AsyncResult.getOrElse($.queries.content, () => []).find(
				(each) => each.path === path,
			)
			const title = row === undefined ? path : toEntry(row, namesOf($.queries)).title
			return $.evolve({ busy: (busy) => without(busy, paths) }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.changeFailed),
						text: heldFile($.props.where, title),
						type: 'error',
					},
				}),
			)
		},
		FinishedUpload: ($, { count }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.uploaded, { count }),
						type: 'success',
					},
				}),
			),
		FailedUpload: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.changeFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		Ignored: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { where, instanceId } = h.props
		const instance = AsyncResult.isSuccess(h.queries.instance) ? h.queries.instance.value : null
		const lock = lockOf(
			instance,
			AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value : [],
			instanceId,
		)
		const readOnly = lock !== null
		const member = instance?.sharedInstance?.role === 'member'
		const managed = (entry: ContentEntry) =>
			member && entry.row.source_kind !== null && MANAGED_SOURCES.includes(entry.row.source_kind)
		const switchVersion = (entry: ContentEntry) =>
			instance === null || entry.project === undefined || entry.row.version_id === null
				? undefined
				: ContentListMessage.ClickedSwitchVersion({
						target: {
							path: entry.row.path,
							projectId: entry.project.id,
							versionId: entry.row.version_id,
							title: entry.title,
							iconUrl: entry.project.iconUrl ?? null,
							gameVersion: instance.gameVersion,
							loader:
								entry.type === 'mod' && instance.loader !== 'vanilla' ? instance.loader : null,
						},
					})
		const names = namesOf(h.queries)
		const linked = AsyncResult.isSuccess(h.queries.linked) ? h.queries.linked.value : null
		const instanceSearch =
			where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
		const projectHref = (entry: ContentEntry) =>
			entry.project === undefined
				? undefined
				: AppRoute.Description.href({ params: { id: entry.project.id }, search: instanceSearch })
		const versionHref = (entry: ContentEntry) =>
			entry.project === undefined || entry.version === undefined
				? undefined
				: AppRoute.Version.href({
						params: { id: entry.project.id, version: entry.version.id },
						search: instanceSearch,
					})
		const browseHref = AppRoute.Browse.href({
			params: { projectType: h.props.projectType ?? 'mod' },
			search: instanceSearch,
		})
		const addButtons = [
			FileDrop(h, {
				key: 'upload',
				props: { multiple: true, disabled: readOnly },
				onEmit: {
					Picked: ({ files }) => ContentListMessage.ChoseFiles({ files }),
					Rejected: () => undefined,
				},
				view: (drop) =>
					drop
						.trigger(Button(h, { type: 'outlined', size: 'lg', disabled: readOnly }))
						.children(FolderOpenIcon(h).class('size-5'), intl.formatMessage(messages.uploadFiles)),
			}),
			ButtonLink(h, {
				href: browseHref,
				type: 'colored',
				color: 'brand',
				size: 'lg',
				disabled: readOnly,
			}).children(CompassIcon(h).class('size-5'), intl.formatMessage(messages.browseContent)),
		]

		return h.div.class('flex flex-col gap-4 pb-6').children(
			lock !== null &&
				Admonition(h, {
					type: 'info',
					header: intl.formatMessage(messages.readOnly),
					body: intl.formatMessage(lock),
				}),
			h.children.linkedCard(),
			ReadyTransition(h, {
				key: 'ready',
				pending: AsyncResult.isInitial(h.queries.content),
				content: AsyncResult.match(h.queries.content, {
					onInitial: () =>
						h.p.class('text-secondary').children(intl.formatMessage(messages.loading)),
					onFailure: ({ cause }) =>
						LoadFailed(h, intl, where, intl.formatMessage(messages.failedToLoad), cause),
					onSuccess: ({ value: rows }) => {
						const entries = rows.map((row) => toEntry(row, names))
						if (entries.length === 0)
							return EmptyState(h, {
								type: 'empty-inbox',
								heading: intl.formatMessage(
									linked !== null ? messages.noExtraContentInstalled : messages.noContentInstalled,
								),
								description:
									linked !== null
										? intl.formatMessage(messages.emptyModpackHint)
										: intl.formatMessage(messages.emptyHint, {
												contentType: formatContentTypeSentence(
													intl.formatMessage,
													h.props.projectType,
													2,
													'content',
												),
											}),
								// A pack's own update is found by Refresh too, even with nothing added on top.
								actions:
									linked !== null
										? [
												...addButtons,
												Button(h, {
													type: 'outlined',
													size: 'lg',
													disabled: h.isRunning(RefreshUpdates),
												})
													.on('click', ContentListMessage.ClickedRefresh())
													.children(
														RefreshCwIcon(h).class('size-5'),
														intl.formatMessage(commonMessages.refreshButton),
													),
											]
										: addButtons,
							})
						const shown = sortEntries(
							applyMetadata(applyFilters(entries, model.filters, model.search), model.metadata),
							model.sort,
						)
						const selected = entries.filter(({ row }) => model.selected.includes(row.path))
						const updatable = entries.filter(
							({ row }) => row.update_version_id !== null && !row.locked,
						)
						const updateItems = (selected.length > 0 ? selected : entries).flatMap(
							({ row, title, project, version }) => {
								// The engine's update stands even when Modrinth's version lookup failed.
								const next = row.locked ? null : row.update_version_id
								return next === null
									? []
									: [
											{
												path: row.path,
												title,
												iconUrl: project?.iconUrl ?? null,
												current: version?.versionNumber ?? row.file_name,
												next: names.versions.get(next)?.versionNumber ?? next,
												versionId: next,
											},
										]
							},
						)
						const selectable = shown.filter((entry) => !managed(entry))
						const allShownSelected =
							selectable.length > 0 &&
							selectable.every(({ row }) => model.selected.includes(row.path))
						return h.div.class('flex flex-col gap-2').children(
							linked !== null &&
								h.span
									.class('mb-2 text-xl font-semibold text-contrast')
									.children(intl.formatMessage(messages.additionalContent)),
							entries.some(managed) &&
								Admonition(h, { type: 'info', body: intl.formatMessage(messages.managed) }),
							h.div.class('flex flex-wrap items-center gap-2').children(
								Input(h, {
									key: 'search',
									value: model.search,
									icon: SearchIcon,
									clearable: true,
									size: 'medium',
									wrapperClass: 'flex-1 min-w-0',
									// Counts what the search and filters leave, as Modrinth's does.
									placeholder: intl.formatMessage(messages.searchPlaceholder, {
										count: shown.length,
										contentType: formatContentTypeSentence(
											intl.formatMessage,
											'project',
											shown.length,
										),
									}),
									onInput: (search) =>
										ContentListMessage.UpdatedSearch({ search: String(search ?? '') }),
									onClear: ContentListMessage.UpdatedSearch({ search: '' }),
								}),
								h.div.class('flex gap-2').children(...addButtons),
							),
							h.div.class('flex items-start gap-2').children(
								h.div.class('flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2').children(
									SortMenu(h, model.sort, model.sortOpen, intl),
									h.div.class('relative min-w-0').children(
										h.div.class('absolute -left-2 top-[5px] h-6 w-px bg-surface-5'),
										FilterPills(h, {
											value: model.filters,
											all: intl.formatMessage(commonMessages.allProjectType),
											options: filterOptions(entries).map((id) => ({
												id,
												label:
													id === 'enabled'
														? intl.formatMessage(messages.enabled)
														: id === 'disabled'
															? intl.formatMessage(messages.disabled)
															: id in commonProjectTypeCategoryMessages
																? intl.formatMessage(
																		commonProjectTypeCategoryMessages[
																			id as keyof typeof commonProjectTypeCategoryMessages
																		],
																	)
																: id,
											})),
											onInput: (filters) => ContentListMessage.ChangedFilters({ filters }),
										}),
									),
									h.div
										.class(
											'relative flex flex-wrap items-center gap-1.5 [&>div:last-of-type]:!h-[34px] [&>div:last-of-type]:!min-h-0 [&>div:last-of-type]:!gap-1.5',
										)
										.children(
											h.div.class('absolute -left-2 top-[5px] h-6 w-px bg-surface-5'),
											DropdownFilterBar(h, {
												key: 'metadata',
												props: {
													label: intl.formatMessage(messages.filter),
													addLabel: intl.formatMessage(messages.filter),
													showIcon: false,
													addClass: METADATA_TRIGGER,
													categories: metadataCategories(entries, intl),
													value: model.metadata,
												},
												onEmit: {
													Changed: ({ key, values }) =>
														ContentListMessage.ChangedMetadata({ key, values }),
													ClearedAll: () => ContentListMessage.ClearedMetadata(),
													Toggled: () => undefined,
													Hovered: () => undefined,
												},
											}),
										),
								),
								h.div.class('flex shrink-0 items-center gap-2').children(
									updatable.length > 0 &&
										!readOnly &&
										Button(h, { type: 'quiet' })
											.class('!text-sm !font-medium')
											.on('click', ContentListMessage.ClickedUpdateAll({ items: updateItems }))
											.children(DownloadIcon(h), intl.formatMessage(messages.updateAll)),
									Button(h, { type: 'quiet', disabled: h.isRunning(RefreshUpdates) })
										.class('!text-sm !font-medium')
										.on('click', ContentListMessage.ClickedRefresh())
										.children(RefreshCwIcon(h), intl.formatMessage(commonMessages.refreshButton)),
								),
							),
							h.div
								.attr('role', 'table')
								.class(
									'@container mt-2 overflow-clip rounded-xl border border-solid border-surface-4 shadow-sm',
								)
								.children(
									h.div
										.attr('role', 'row')
										.class(
											shown.length === 0
												? 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] items-center gap-x-4 px-3'
												: CONTENT_COLUMNS,
											'h-12 bg-surface-3',
										)
										.children(
											h.div.class('flex items-center gap-4').children(
												Checkbox(h, {
													key: 'select-all',
													value: allShownSelected,
													indeterminate: !allShownSelected && selected.length > 0,
													disabled: readOnly,
													description: intl.formatMessage(commonMessages.selectAllLabel),
													onInput: (all) =>
														ContentListMessage.SelectedAll({
															paths: all ? selectable.map(({ row }) => row.path) : [],
														}),
												}),
												h.span
													.attr('role', 'columnheader')
													.class('font-semibold text-secondary')
													.children(intl.formatMessage(messages.project)),
											),
											// With no rows there are no actions to make room for, so the old table kept this column.
											h.span
												.attr('role', 'columnheader')
												.class('font-semibold text-secondary', shown.length > 0 && WIDE_ONLY)
												.children(intl.formatMessage(messages.version)),
											!readOnly &&
												h.span
													.attr('role', 'columnheader')
													.class('text-right font-semibold text-secondary')
													.children(intl.formatMessage(messages.actions)),
										),
									shown.length === 0
										? h.div
												.class('flex items-center justify-center py-12')
												.children(intl.formatMessage(messages.noContentFound))
										: h.div.class('flex flex-col').children(
												shown.map((entry, index) =>
													ContentRow(h, {
														entry,
														intl,
														readOnly: readOnly || managed(entry),
														selected: model.selected.includes(entry.row.path),
														busy: model.busy.includes(entry.row.path),
														projectHref: projectHref(entry),
														versionHref: versionHref(entry),
														onSelect: (selected) =>
															ContentListMessage.SelectedRow({ path: entry.row.path, selected }),
														onToggle: (enabled) =>
															ContentListMessage.ClickedChange({
																paths: [entry.row.path],
																change: enabled ? 'enable' : 'disable',
															}),
														onUpdate: ContentListMessage.ClickedChange({
															paths: [entry.row.path],
															change: 'update',
														}),
														onRemove: ContentListMessage.ClickedRemove({
															paths: [entry.row.path],
														}),
														onFreeze: (locked) =>
															ContentListMessage.ClickedChange({
																paths: [entry.row.path],
																change: locked ? 'freeze' : 'unfreeze',
															}),
														onCopyLink: ContentListMessage.ClickedCopyLink({
															url: `https://modrinth.com/${entry.project?.projectType ?? 'mod'}/${entry.project?.slug ?? entry.project?.id ?? ''}`,
														}),
														onSwitchVersion: switchVersion(entry),
													}).class(
														'border-0 border-t border-solid border-surface-4',
														model.selected.includes(entry.row.path)
															? 'bg-surface-2.5'
															: index % 2 === 1
																? 'bg-surface-1.5'
																: 'bg-surface-2',
													),
												),
											),
								),
							selected.length > 0 && SelectionBar(h, { selected, updateItems, intl }),
						)
					},
				}),
			}),
			h.children.updateAll(),
			h.children.switchVersion(),
			ConfirmModal(h, {
				key: 'remove',
				props: {
					open: model.removing !== null,
					title: intl.formatMessage(messages.deleteTitle, { count: model.removing?.length ?? 0 }),
					description: intl.formatMessage(messages.deleteDescription),
					proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
					markdown: false,
				},
				onEmit: {
					Proceed: () => ContentListMessage.ConfirmedRemove(),
					Hide: () => ContentListMessage.ClosedRemove(),
					AfterHide: () => undefined,
				},
			}),
		)
	},
})

/** The menu that picks how the list sorts. */
const SortMenu = (h: Html.H<ContentListMessage>, sort: ContentSort, open: boolean, intl: VIntl) => {
	const format = intl.formatMessage
	const label = format(SORT_LABELS[sort])
	return ActionMenu(h, {
		key: 'sort',
		label: format(messages.sortBy, { mode: label }),
		open,
		onOpenChange: (open) => ContentListMessage.ToggledSort({ open }),
		options: ContentSort.map((option) => ({
			id: option,
			label: format(SORT_LABELS[option]),
			icon: SORT_ICONS[option],
			onPick: ContentListMessage.PickedSort({ sort: option }),
		})),
		view: (menu) =>
			menu.button(
				Button(h, {})
					.attr('aria-label', format(messages.sortBy, { mode: label }))
					.class('!h-[34px] !text-sm !font-medium')
					.children(SORT_ICONS[sort](h), label, DropdownIcon(h)),
			),
	})
}

/** The bar of actions on the selected files, pinned to the bottom of the window. */
const SelectionBar = (
	h: Html.H<ContentListMessage>,
	{
		selected,
		updateItems,
		intl,
	}: {
		readonly selected: ReadonlyArray<ContentEntry>
		readonly updateItems: ReadonlyArray<UpdateItem>
		readonly intl: VIntl
	},
) => {
	const paths = selected.map(({ row }) => row.path)
	const allEnabled = selected.every(({ row }) => row.enabled)
	const allDisabled = selected.every(({ row }) => !row.enabled)
	return h.div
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
						.on('click', ContentListMessage.ClearedSelection())
						.children(XIcon(h), intl.formatMessage(commonMessages.clearButton)),
					h.div.class('ml-auto flex items-center gap-0.5').children(
						updateItems.length > 0 &&
							Button(h, { type: 'quiet' })
								.on('click', ContentListMessage.ClickedUpdateAll({ items: updateItems }))
								.children(DownloadIcon(h), intl.formatMessage(commonMessages.updateButton)),
						Button(h, { type: 'quiet', disabled: allEnabled })
							.on('click', ContentListMessage.ClickedChange({ paths, change: 'enable' }))
							.children(PowerIcon(h), intl.formatMessage(commonMessages.enableButton)),
						Button(h, { type: 'quiet', disabled: allDisabled })
							.on('click', ContentListMessage.ClickedChange({ paths, change: 'disable' }))
							.children(PowerOffIcon(h), intl.formatMessage(commonMessages.disableButton)),
						h.div.class('mx-1 h-6 w-px bg-surface-5'),
						Button(h, { type: 'quiet', color: 'red' })
							.on('click', ContentListMessage.ClickedRemove({ paths }))
							.children(TrashIcon(h), intl.formatMessage(commonMessages.deleteLabel)),
					),
				),
		)
}

export const ContentList = ContentListNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceInfo.layer,
			Workflows.layer,
			InstanceContent.layer,
			LinkedModpack.layer,
			GetProject.layer,
			GetVersion.layer,
			GetTeamMembers.layer,
			ChangeContent.layer,
			RefreshUpdates.layer,
			UploadContent.layer,
		),
	),
)
