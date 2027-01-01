import type { ContentGroup, ContentRow, Instance, WorkflowRun } from '@amberite/contracts/engine'
import type { Organization, Project, TeamMember, Version } from '@amberite/contracts/modrinth'
import { ContentGroups } from '@amberite/client-runtime/queries/content/ContentGroups'
import {
	InstanceContent,
	InstanceInfo,
	LinkedModpack,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetOrganization,
	GetProject,
	GetTeamMembers,
	GetVersion,
} from '@amberite/client-runtime/queries/modrinth'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { Workflows } from '@amberite/client-runtime/queries/workflows'
import { Where } from '@amberite/client-runtime/instances'
import { ReadyTransition } from '@amberite/ui/components/base/ReadyTransition'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { UnknownFileWarningModal } from '@amberite/ui/components/modal/UnknownFileWarningModal'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import {
	commonMessages,
	formatContentTypeSentence,
	groupingMessages,
} from '@amberite/ui/utils/common-messages'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlFiles } from 'effect/ui/html'
import { FileDrop } from 'effect/ui/kit'

import { InlineBackup } from '../../installation/InlineBackup.ts'
import { AppRoute } from '../../routes.ts'
import {
	ChangeContent,
	ChangeContentGroups,
	CheckFiles,
	CopyLink,
	RefreshUpdates,
	RetryContent,
	SetSides,
	ShowFile,
	ShowTab,
	StopWarning,
	UploadContent,
} from '../commands.ts'
import {
	engineType,
	GroupChange,
	itemKey,
	itemKeys,
	newGroupName,
	shiftGroup,
	UNGROUPED,
} from '../content-groups.ts'
import { ContentView, defaultContentView, layOut, sectionKey } from '../content-view.ts'
import {
	type ContentEntry,
	type ContentType,
	dependentsOf,
	heldFile,
	isOn,
	type Names,
	projectIds,
	toEntry,
	versionIds,
} from '../content.ts'
import { KeptContentView, SaveContentView } from '../kept-view.ts'
import { type ContentChange, ContentMessage, SideQuestion } from '../message.ts'
import { messages } from '../messages.ts'
import { readPreferences } from '../../servers/preferences.ts'
import { sidesToRestore, sideWarning } from '../sides.ts'
import { ConfirmDelete } from './ConfirmDelete.ts'
import { ContentDependencyWarningModal } from './ContentDependencyWarningModal.ts'
import { summarize } from './ContentSummary.ts'
import { BulkChange, ContentSelectionBar } from './ContentSelectionBar.ts'
import { ContentTable, type RowLinks } from './ContentTable.ts'
import { ContentToolbar } from './ContentToolbar.ts'
import { ConfirmSide } from './EnabledFor.ts'
import { LoadFailed } from './LoadFailed.ts'
import { SharedContentCard } from './SharedContentCard.ts'
import { LinkedModpackCard } from './LinkedModpackCard.ts'
import { SwitchTarget, SwitchVersionModal } from './SwitchVersionModal.ts'
import { UpdateAllModal, UpdateItem } from './UpdateAllModal.ts'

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
	readonly organizations: Lookups<Organization | null>
}): Names => ({
	projects: loaded(queries.projects),
	versions: loaded(queries.versions),
	teams: loaded(queries.teams),
	organizations: loaded(queries.organizations),
})

/** An install is changing the instance, so the engine refuses any other change. */
const isInstalling = (
	instance: Instance | null,
	runs: ReadonlyArray<WorkflowRun>,
	instanceId: string,
) =>
	runs.some((run) => run.instanceId === instanceId && run.status._tag === 'Running') ||
	instance?.installStage === 'minecraftInstalling' ||
	instance?.installStage === 'packInstalling'

const without = (paths: ReadonlyArray<string>, gone: ReadonlyArray<string>) =>
	paths.filter((path) => !gone.includes(path))

/** Whether a change still runs on one of `paths`, which gives the file another path. */
const isBusy = ({ busy }: { readonly busy: ReadonlyArray<string> }, paths: ReadonlyArray<string>) =>
	paths.some((path) => busy.includes(path))

const isSwitch = (change: ContentChange) => change === 'enable' || change === 'disable'

const skipsWarnings = (
	settings: AsyncResult.AsyncResult<{ readonly skipNonEssentialWarnings: boolean }, unknown>,
) => AsyncResult.isSuccess(settings) && settings.value.skipNonEssentialWarnings

/** Whether `paths` are the files whose removal `after` waits for. */
const isRemovalOf = (
	after: typeof ContentListModel.Type.disableAfter,
	paths: ReadonlyArray<string>,
) =>
	after !== null &&
	after.removing.length === paths.length &&
	after.removing.every((path) => paths.includes(path))

/** Switches a server's files one by one, so that each can be switched back while the rest go. */
const switchOnServer = (shown: Shown, paths: ReadonlyArray<string>, change: ContentChange) =>
	shownOf(shown)
		.entries.filter(({ row }) => paths.includes(row.path) && !isBusy(shown.model, [row.path]))
		.map((entry) => {
			const { path } = entry.row
			// Its file is on already, only no side has it.
			return change === 'enable' && entry.row.enabled && !isOn(entry)
				? SetSides.make({
						...at(shown.props),
						path,
						sides: sidesToRestore(entry).map((side) => ({ side, enabled: true })),
					})
				: ChangeContent.make({ ...at(shown.props), paths: [path], change })
		})

/** Starts removing `paths`. */
const removed = (paths: ReadonlyArray<string>, type: ContentType) => ({
	busy: (busy: ReadonlyArray<string>) => [...busy, ...paths],
	selected: (selected: ReadonlyArray<string>) => without(selected, paths),
	bulk: (bulk: BulkChange | null) =>
		paths.length > 1 ? { change: 'remove' as const, paths, type } : bulk,
})

/** Keeps files listed after a change, whatever is filtered. */
const retain = (...paths: ReadonlyArray<string>) => ({
	retained: (retained: ReadonlyArray<string>) => [...retained, ...paths],
})

const isBulkOn = (bulk: BulkChange | null, paths: ReadonlyArray<string>) =>
	bulk?.paths.every((path) => paths.includes(path)) === true

/** How many of its files `bulk` has changed, by what the list shows of them now. */
const changedBy = ({ change, paths }: BulkChange, entries: ReadonlyArray<ContentEntry>) =>
	paths.filter((path) => {
		const entry = entries.find(({ row }) => row.path === path)
		return change === 'remove' ? entry === undefined : entry?.row.enabled === (change === 'enable')
	}).length

/** A change on `paths` ended, whether it worked or not. */
const ended = (paths: ReadonlyArray<string>) => ({
	busy: (busy: ReadonlyArray<string>) => without(busy, paths),
	bulk: (bulk: BulkChange | null) => (isBulkOn(bulk, paths) ? null : bulk),
})

/** As `ended`, picking the files of a bulk change that `failed` again, for another try. */
const endedWithout = (
	bulk: BulkChange | null,
	paths: ReadonlyArray<string>,
	failed: ReadonlyArray<string>,
) => ({
	...ended(paths),
	selected: (selected: ReadonlyArray<string>) =>
		isBulkOn(bulk, paths) ? [...new Set([...selected, ...failed])] : selected,
})

const valueOf = <A, B>(result: AsyncResult.AsyncResult<A, unknown>, otherwise: B): A | B =>
	AsyncResult.isSuccess(result) ? result.value : otherwise

const ContentListModel = Schema.Struct({
	/** How the list is laid out, once changed on this visit; null shows the kept one. */
	view: Schema.NullOr(ContentView),
	/** What is searched for on each tab. */
	searches: Schema.Record(Schema.String, Schema.String),
	/** Files changed here, which stay listed though a filter no longer matches them. */
	retained: Schema.Array(Schema.String),
	addMenuOpen: Schema.Boolean,
	/** The table's header is pinned to the top of the page. */
	stuck: Schema.Boolean,
	selected: Schema.Array(Schema.String),
	/** The row picked last, where a Shift-click's range starts. */
	picked: Schema.NullOr(Schema.String),
	/** Files waiting for the user to confirm their removal, still counted while the question closes. */
	removing: Schema.Struct({
		open: Schema.Boolean,
		paths: Schema.Array(Schema.String),
		/** Counts the openings, so each offers a backup anew. */
		opening: Schema.Number,
		backingUp: Schema.Boolean,
	}),
	/** Files other files need, asked about as `removing` is, with the files that need each. */
	removingNeeded: Schema.Struct({
		open: Schema.Boolean,
		paths: Schema.Array(Schema.String),
		dependents: Schema.Array(
			Schema.Struct({ path: Schema.String, needs: Schema.Array(Schema.String) }),
		),
		disableDependents: Schema.Boolean,
		opening: Schema.Number,
		backingUp: Schema.Boolean,
	}),
	/** Files to turn off once the removal of `removing` finishes. */
	disableAfter: Schema.NullOr(
		Schema.Struct({ removing: Schema.Array(Schema.String), paths: Schema.Array(Schema.String) }),
	),
	/** The row whose menu is open. */
	menuOpen: Schema.NullOr(Schema.String),
	/** Files a change of version is replacing. */
	installing: Schema.Array(Schema.String),
	/** Picked files that wait while the user is asked about the first of `unknown`. */
	uploading: Schema.Struct({
		open: Schema.Boolean,
		files: Schema.Array(Schema.instanceOf(File)),
		unknown: Schema.Array(Schema.instanceOf(File)),
		offerSandbox: Schema.Boolean,
		sandbox: Schema.Boolean,
	}),
	/** Files a change is running on. */
	busy: Schema.Array(Schema.String),
	/** The change running on what was selected, which the selection bar tells about. */
	bulk: Schema.NullOr(BulkChange),
	/** The side asked about, still named while its question closes. */
	changingSide: Schema.Struct({ open: Schema.Boolean, question: SideQuestion }),
	updatingAll: Schema.Boolean,
	/** What Update all lists, kept as it opened so a running update doesn't empty it. */
	updateItems: Schema.Array(UpdateItem),
	switching: Schema.NullOr(SwitchTarget),
	/** What the selection waits for before it clears. */
	groupPending: Schema.NullOr(Schema.Literals(['creating', 'ungrouping'])),
	/** Groups made during a search or filter, which show though they are empty. */
	createdGroups: Schema.Array(Schema.String),
	/** The new group whose name is asked for. */
	renaming: Schema.NullOr(Schema.String),
	/** The group being deleted, still named while its question closes. */
	deletingGroup: Schema.Struct({
		open: Schema.Boolean,
		groupId: Schema.String,
		name: Schema.String,
	}),
})

interface Shown {
	readonly props: {
		readonly where: Where
		readonly instanceId: string
		readonly projectType?: string | undefined
		readonly sides?: boolean | undefined
	}
	readonly model: typeof ContentListModel.Type
	readonly queries: Parameters<typeof namesOf>[0] & {
		readonly instance: AsyncResult.AsyncResult<Instance, unknown>
		readonly content: AsyncResult.AsyncResult<ReadonlyArray<ContentRow>, unknown>
		readonly groups: AsyncResult.AsyncResult<ReadonlyArray<ContentGroup>, unknown>
		readonly view: AsyncResult.AsyncResult<ContentView, unknown>
	}
}

/** The share someone else pushes to this instance. */
const memberShareOf = (instance: Instance | null) =>
	instance?.sharedInstance?.role === 'member' ? instance.sharedInstance : null

/** The files left after removing `paths` that need one of them, with the ones each needs. */
const neededBy = (shown: Shown, paths: ReadonlyArray<string>) => {
	const { entries } = shownOf(shown)
	return dependentsOf(
		entries.filter(({ row }) => paths.includes(row.path)),
		entries.filter(({ row }) => !paths.includes(row.path)),
		namesOf(shown.queries).versions,
	).map(({ entry, needs }) => ({ path: entry.row.path, needs: needs.map(({ row }) => row.path) }))
}

/** What the list shows now, for the view and for what a message acts on. */
const shownOf = ({ props, model, queries }: Shown) => {
	const instance = valueOf(queries.instance, null)
	const names = namesOf(queries)
	const changeable = {
		member: instance?.sharedInstance?.role === 'member',
		locked: instance?.contentLocked === true,
	}
	const entries = valueOf(queries.content, []).map((row) => toEntry(row, names, changeable))
	const view = model.view ?? valueOf(queries.view, defaultContentView)
	const list = layOut({
		where: props.where,
		instance,
		entries,
		view,
		address: props.projectType,
		searches: model.searches,
		groups: valueOf(queries.groups, []),
		retained: model.retained,
		createdGroups: model.createdGroups,
		sides: props.sides === true,
	})
	return {
		instance,
		entries,
		view,
		list,
		selected: list.items.filter(({ row }) => model.selected.includes(row.path)),
	}
}

const at = ({ where, instanceId }: Shown['props']) => ({ where, instanceId })

const changeGroups = (props: Shown['props'], change: GroupChange) =>
	ChangeContentGroups.make({ ...at(props), change }).pipe(
		Command.match({
			onSuccess: (created) => ContentMessage.FinishedGroupChange({ change, created }),
			onFailure: ({ reason }) => ContentMessage.FailedGroupChange({ reason }),
		}),
	)

/** `view` with content of `type` in custom groups. */
const inCustomGroups = (view: ContentView, type: ContentType): ContentView => ({
	...view,
	groupBy: { ...view.groupBy, [type]: 'custom' },
})

const failed = (title: string, text: string) =>
	NotificationChange.Added({ notification: { title, text, type: 'error' } })

/** What to call a change that failed. Only a server names it. */
const failedTitle = (
	{
		props,
		reads,
	}: { readonly props: { readonly where: Where }; readonly reads: { readonly intl: VIntl } },
	change: ContentChange | null,
	paths: ReadonlyArray<string>,
	name: string,
) => {
	const t = reads.intl.formatMessage
	if (props.where._tag === 'Local') return t(commonMessages.errorNotificationTitle)
	switch (change) {
		case 'enable':
		case 'disable':
			return t(messages.toggleFailed, { name })
		case 'remove':
			return t(paths.length > 1 ? messages.bulkRemoveFailed : messages.removeFailed)
		default:
			return t(commonMessages.errorNotificationTitle)
	}
}

/** What the picker offers for each kind of content, as Modrinth's does. */
const UPLOADED: Record<ContentType, string> = {
	mod: '.jar',
	plugin: '.jar',
	datapack: '.zip',
	resourcepack: '.zip',
	shader: '.zip',
}

/** What a file can switch its version from, once its instance is known. */
const switchTargetOf = (
	{ row, title, project, type }: ContentEntry,
	instance: Instance | null,
): SwitchTarget | undefined =>
	instance === null || row.project_id === null || row.version_id === null
		? undefined
		: {
				path: row.path,
				projectId: row.project_id,
				versionId: row.version_id,
				title,
				iconUrl: project?.iconUrl ?? null,
				projectType: type,
				gameVersion: instance.gameVersion,
				loader: instance.loader,
			}

/** The files of `entries` with an update, as Update all lists them. */
const updatesOf = (entries: ReadonlyArray<ContentEntry>, instance: Instance | null) =>
	entries.flatMap((entry): ReadonlyArray<UpdateItem> => {
		const target = switchTargetOf(entry, instance)
		return entry.update === null || target === undefined
			? []
			: [
					{
						target: { ...target, initialVersionId: entry.update },
						path: entry.row.path,
						current: entry.version?.versionNumber ?? entry.row.file_name,
						updateTo: entry.update,
					},
				]
	})

/** `target` by the name and icon known now, as a popup can open before Modrinth answers with them. */
const named = <T extends SwitchTarget>(target: T, entries: ReadonlyArray<ContentEntry>): T => {
	const entry = entries.find(({ row }) => row.project_id === target.projectId)
	return entry === undefined
		? target
		: { ...target, title: entry.title, iconUrl: entry.project?.iconUrl ?? null }
}

/** `item` as `named` has it, and by its version's number once known. */
const namedUpdate = (item: UpdateItem, entries: ReadonlyArray<ContentEntry>): UpdateItem => ({
	...item,
	target: named(item.target, entries),
	current:
		entries.find(({ row }) => row.version_id === item.target.versionId)?.version?.versionNumber ??
		item.current,
})

const ContentListEvents = UiSchema.TaggedEnum({
	/** The user asked for the page's installation settings. */
	OpenedInstallation: {},
})

/**
 * An instance's content tab, wherever the instance lives: its linked modpack, then the files
 * outside it on a tab per type, with search, filters, groups, selection and the changes each file
 * takes. The instance page and a server's page both draw it. `projectType` is the tab their
 * address names.
 */
export const ContentListNoDeps = Html.component({
	name: 'ContentList',
	props: Schema.Struct({
		...At,
		projectType: Schema.optional(Schema.String),
		/** The page says above the list what provides part of the content. */
		provided: Schema.optional(Schema.Boolean),
		/** Whether each file can be turned on or off for the server and for its players. */
		sides: Schema.optional(Schema.Boolean),
		/** Why nothing can change now, for a reason the page already shows. */
		busy: Schema.optional(Schema.String),
	}),
	model: ContentListModel,
	message: ContentMessage,
	events: ContentListEvents,
	reads: { intl: I18n },
	queries: {
		instance: {
			query: InstanceInfo,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		runs: { query: Workflows, args: ({ props }) => ({ where: props.where }) },
		settings: { query: WatchClientSettings, args: () => ({}) },
		content: {
			query: InstanceContent,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		linked: {
			query: LinkedModpack,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		groups: {
			query: ContentGroups,
			args: ({ props }) => ({ where: props.where, instanceId: props.instanceId }),
		},
		view: {
			query: KeptContentView,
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
							AsyncResult.isSuccess(result) && !result.value.organization
								? [result.value.team]
								: [],
						),
					),
				].map((id) => ({ id })),
		},
		organizations: {
			queryMany: GetOrganization,
			args: ({ queries }) =>
				[
					...new Set(
						queries.projects.flatMap(({ result }) =>
							AsyncResult.isSuccess(result) && result.value.organization
								? [result.value.organization]
								: [],
						),
					),
				].map((id) => ({ id })),
		},
	},
	// Leaving ends a running change, so nothing would tell this page that it finished.
	restore: (model) => ({
		...model,
		busy: [],
		bulk: null,
		groupPending: null,
		updatingAll: false,
		switching: null,
		removing: { ...model.removing, open: false, backingUp: false },
		removingNeeded: { ...model.removingNeeded, open: false, backingUp: false },
		disableAfter: null,
		menuOpen: null,
		installing: [],
		uploading: { open: false, files: [], unknown: [], offerSandbox: false, sandbox: false },
		changingSide: { ...model.changingSide, open: false },
		deletingGroup: { ...model.deletingGroup, open: false },
	}),
	// Bound so a run they start outlives a re-render that moves them, such as the lock appearing.
	children: ($) => {
		const { where, instanceId, busy } = $.props
		const linked = AsyncResult.isSuccess($.queries.linked) ? $.queries.linked.value : null
		const instance = AsyncResult.isSuccess($.queries.instance) ? $.queries.instance.value : null
		const installing = isInstalling(
			instance,
			AsyncResult.isSuccess($.queries.runs) ? $.queries.runs.value : [],
			instanceId,
		)
		const share = where._tag === 'Local' ? memberShareOf(instance) : null
		const link = instance?.link ?? null
		const serverProjectId =
			link?._tag === 'ServerProject'
				? link.projectId
				: link?._tag === 'ServerProjectModpack'
					? link.serverProjectId
					: null
		const uploaded = link?._tag === 'ImportedModpack' ? link : null
		const { entries } = shownOf($)
		return {
			sharedCard:
				(share !== null || serverProjectId !== null) &&
				instance !== null &&
				Component.child(SharedContentCard, {
					props: {
						instanceId,
						name: instance.name,
						iconPath: instance.iconPath,
						share,
						serverProjectId: share === null ? serverProjectId : null,
						updating: installing,
					},
					onEmit: { OpenedInstallation: () => ContentMessage.ClickedInstallation() },
				}),
			linkedCard:
				share === null &&
				serverProjectId === null &&
				(linked !== null || uploaded !== null) &&
				Component.child(LinkedModpackCard, {
					props: {
						where,
						instanceId,
						name: instance?.name ?? '',
						linked,
						packName: uploaded?.name ?? null,
						iconPath: instance?.iconPath ?? null,
						updating: installing,
						busy,
						gameVersion: instance?.gameVersion ?? '',
						loader: instance?.loader ?? '',
						// A Core refuses it, and a friend's or a server project's modpack only changes with theirs.
						canSwitch:
							where._tag === 'Local' &&
							instance?.link?._tag === 'ModrinthModpack' &&
							!instance.contentLocked,
					},
					onEmit: { OpenedInstallation: () => ContentMessage.ClickedInstallation() },
				}),
			updateAll: Component.child(UpdateAllModal, {
				props: {
					open: $.model.updatingAll,
					where,
					instanceId,
					items: $.model.updateItems.map((item) => namedUpdate(item, entries)),
					locked: installing || busy !== undefined,
				},
				onEmit: {
					Closed: (): ContentMessage => ContentMessage.ClosedUpdateAll(),
					Installing: ({ paths }) => ContentMessage.StartedInstall({ paths }),
					Settled: ({ paths }) => ContentMessage.SettledInstall({ paths }),
				},
			}),
			switchVersion: Component.child(SwitchVersionModal, {
				props: {
					where,
					instanceId,
					target: $.model.switching === null ? null : named($.model.switching, entries),
					locked: installing || busy !== undefined,
					refused: busy,
				},
				onEmit: {
					Closed: (): ContentMessage => ContentMessage.ClosedSwitchVersion(),
					PickedPack: () => undefined,
					Installing: ({ paths }) => ContentMessage.StartedInstall({ paths }),
					Settled: ({ paths }) => ContentMessage.SettledInstall({ paths }),
				},
			}),
		}
	},
}).make({
	init: () => ({
		view: null,
		searches: {},
		retained: [],
		addMenuOpen: false,
		stuck: false,
		selected: [],
		picked: null,
		removing: { open: false, paths: [], opening: 0, backingUp: false },
		removingNeeded: {
			open: false,
			paths: [],
			dependents: [],
			disableDependents: false,
			opening: 0,
			backingUp: false,
		},
		disableAfter: null,
		menuOpen: null,
		installing: [],
		uploading: { open: false, files: [], unknown: [], offerSandbox: false, sandbox: false },
		busy: [],
		bulk: null,
		changingSide: {
			open: false,
			question: { path: '', side: 'server', enabled: true, warning: 'incompatible', title: '' },
		},
		updatingAll: false,
		updateItems: [],
		switching: null,
		groupPending: null,
		createdGroups: [],
		renaming: null,
		deletingGroup: { open: false, groupId: '', name: '' },
	}),
	update: {
		SelectedType: ($, { type }) => {
			const view = { ...shownOf($).view, type }
			const { where, instanceId } = $.props
			const params = { id: instanceId, type }
			return $.evolve({
				view,
				selected: [],
				picked: null,
				retained: [],
				createdGroups: [],
				stuck: false,
			}).run(
				SaveContentView.make({ ...at($.props), view }),
				ShowTab.make({
					href:
						where._tag === 'Core'
							? AppRoute.ServerManageContentFilter.href({ params })
							: AppRoute.InstanceContentFilter.href({ params }),
				}),
			)
		},
		UpdatedSearch: ($, { search }) => {
			const { type, filters } = shownOf($).list
			const filtering = search.trim() !== '' || Object.keys(filters).length > 0
			return $.evolve({
				searches: (searches) => ({ ...searches, [type]: search }),
				retained: [],
				createdGroups: (ids) => (filtering ? ids : []),
			})
		},
		ChangedFilter: ($, { key, values }) => {
			const { view, list } = shownOf($)
			const { [key]: _, ...others } = list.filters
			const filters = values.length === 0 ? others : { ...others, [key]: values }
			const filtering = list.search.trim() !== '' || Object.keys(filters).length > 0
			const next = { ...view, filters: { ...view.filters, [list.type]: filters } }
			return $.evolve({
				view: next,
				retained: [],
				createdGroups: (ids) => (filtering ? ids : []),
			}).run(SaveContentView.make({ ...at($.props), view: next }))
		},
		PickedSort: ($, { sort }) => {
			const { view, list } = shownOf($)
			const next = { ...view, sorts: { ...view.sorts, [list.type]: sort } }
			return $.evolve({ view: next }).run(SaveContentView.make({ ...at($.props), view: next }))
		},
		PickedGroupBy: ($, { groupBy }) => {
			const { view, list } = shownOf($)
			const next = { ...view, groupBy: { ...view.groupBy, [list.type]: groupBy } }
			return $.evolve({ view: next, picked: null }).run(
				SaveContentView.make({ ...at($.props), view: next }),
			)
		},
		ToggledAddMenu: ($, { open }) => $.evolve({ addMenuOpen: open }),
		StuckHeader: ($, { stuck }) => $.evolve({ stuck }),

		ClickedChange: ($, { paths, change }) =>
			isBusy($.model, paths)
				? $.model
				: isSwitch(change) && $.props.where._tag === 'Core'
					? $.evolve(retain(...paths)).run(...switchOnServer($, paths, change))
					: $.evolve({
							busy: (busy) => [...busy, ...paths],
							...(isSwitch(change) && retain(...paths)),
						}).run(ChangeContent.make({ ...at($.props), paths, change })),
		ClickedSide: ($, { path, side, enabled }) => {
			if (isBusy($.model, [path])) return $.model
			const entry = shownOf($).entries.find(({ row }) => row.path === path)
			const warning =
				entry === undefined || !readPreferences($.props.instanceId).warnOnIncompatibleContent
					? null
					: sideWarning(entry, side, enabled)
			return entry !== undefined && warning !== null
				? $.evolve({
						changingSide: {
							open: true,
							question: { path, side, enabled, warning, title: entry.title },
						},
					})
				: $.evolve(retain(path)).run(
						SetSides.make({ ...at($.props), path, sides: [{ side, enabled }] }),
					)
		},
		ClosedSide: ($) => $.evolve({ changingSide: (changing) => ({ ...changing, open: false }) }),
		ConfirmedSide: ($) => {
			const { path, side, enabled } = $.model.changingSide.question
			return $.evolve({
				...retain(path),
				changingSide: (changing) => ({ ...changing, open: false }),
			}).run(SetSides.make({ ...at($.props), path, sides: [{ side, enabled }] }))
		},
		FailedSides: ($, { path, reason }) => {
			const name = shownOf($).entries.find(({ row }) => row.path === path)?.title ?? path
			return $.send(
				Notifications,
				failed($.reads.intl.formatMessage(messages.sidesFailed, { name }), reason),
			)
		},
		ClickedBulkChange: ($, { paths, change }) =>
			$.props.where._tag === 'Core'
				? $.evolve({ ...retain(...paths), selected: [] }).run(...switchOnServer($, paths, change))
				: $.evolve({
						busy: (busy) => [...busy, ...paths],
						selected: [],
						bulk: { change, paths, type: shownOf($).list.type },
					}).run(ChangeContent.make({ ...at($.props), paths, change })),
		ClickedRemove: ($, { paths, immediately }) => {
			if (isBusy($.model, paths)) return $.model
			const local = $.props.where._tag === 'Local'
			// Shift doesn't skip this one.
			const dependents = local ? neededBy($, paths) : []
			if (dependents.length > 0)
				return $.evolve({
					removingNeeded: ({ opening }) => ({
						open: true,
						paths,
						dependents,
						disableDependents: false,
						opening: opening + 1,
						backingUp: false,
					}),
				})
			return immediately || (local && skipsWarnings($.queries.settings))
				? $.evolve(removed(paths, shownOf($).list.type)).run(
						ChangeContent.make({ ...at($.props), paths, change: 'remove' }),
					)
				: $.evolve({
						removing: ({ opening }) => ({
							open: true,
							paths,
							opening: opening + 1,
							backingUp: false,
						}),
					})
		},
		ClosedRemove: ($) => $.evolve({ removing: (removing) => ({ ...removing, open: false }) }),
		ToggledDisableDependents: ($, { value }) =>
			$.evolve({ removingNeeded: (needed) => ({ ...needed, disableDependents: value }) }),
		ClosedRemoveNeeded: ($) =>
			$.evolve({ removingNeeded: (needed) => ({ ...needed, open: false }) }),
		ChangedNeededBackup: ($, { running }) =>
			$.evolve({ removingNeeded: (needed) => ({ ...needed, backingUp: running }) }),
		ConfirmedRemoveNeeded: ($) => {
			const { paths, dependents, disableDependents } = $.model.removingNeeded
			const { entries, list } = shownOf($)
			const disable = disableDependents
				? dependents.flatMap(({ path }) =>
						entries.some(({ row }) => row.path === path && row.enabled) ? [path] : [],
					)
				: []
			return $.evolve({
				...removed(paths, list.type),
				removingNeeded: (needed) => ({ ...needed, open: false }),
				disableAfter: disable.length === 0 ? null : { removing: paths, paths: disable },
			}).run(ChangeContent.make({ ...at($.props), paths, change: 'remove' }))
		},
		ConfirmedRemove: ($) => {
			const { paths } = $.model.removing
			return $.evolve({
				...removed(paths, shownOf($).list.type),
				removing: (removing) => ({ ...removing, open: false }),
			}).run(ChangeContent.make({ ...at($.props), paths, change: 'remove' }))
		},
		SelectedRow: ($, { path, range }) => {
			if ($.model.selected.includes(path))
				return $.evolve({ selected: (paths) => without(paths, [path]), picked: path })
			const rows = shownOf($).list.rows.map(({ row }) => row.path)
			const from = $.model.picked === null ? -1 : rows.indexOf($.model.picked)
			const to = rows.indexOf(path)
			const added =
				range && from !== -1 && to !== -1
					? rows.slice(Math.min(from, to), Math.max(from, to) + 1)
					: [path]
			return $.evolve({ selected: (paths) => [...new Set([...paths, ...added])], picked: path })
		},
		SelectedAll: ($, { paths }) => $.evolve({ selected: paths }),
		ClearedSelection: ($) => $.evolve({ selected: [] }),
		ClickedCopyLink: ($, { url }) => $.run(CopyLink.make({ url })),
		ClickedShowFile: ($, { path }) =>
			$.evolve({ menuOpen: null }).run(ShowFile.make({ instanceId: $.props.instanceId, path })),
		ToggledRowMenu: ($, { path, open }) =>
			$.evolve({ menuOpen: (current) => (open ? path : current === path ? null : current) }),
		ClickedInstallation: ($) => $.emit(ContentListEvents.OpenedInstallation()),
		ClickedRefresh: ($) => $.evolve({ retained: [] }).run(RefreshUpdates.make(at($.props))),
		ClickedRetry: ($) => $.run(RetryContent.make(at($.props))),
		ChangedBackup: ($, { running }) =>
			$.evolve({ removing: (removing) => ({ ...removing, backingUp: running }) }),
		ClickedUpdateAll: ($, { items }) => {
			const [only] = items
			return only !== undefined && items.length === 1
				? $.evolve({ switching: only.target })
				: $.evolve({ updatingAll: true, updateItems: items })
		},
		ClosedUpdateAll: ($) => $.evolve({ updatingAll: false }),
		ClickedSwitchVersion: ($, { target }) => $.evolve({ switching: target }),
		ClosedSwitchVersion: ($) => $.evolve({ switching: null }),
		StartedInstall: ($, { paths }) =>
			$.evolve({ installing: (installing) => [...new Set([...installing, ...paths])] }),
		SettledInstall: ($, { paths }) =>
			$.evolve({ installing: (installing) => without(installing, paths) }),

		ToggledSection: ($, { id }) => {
			const { view, list } = shownOf($)
			// A search or filter shows every section open, so there is nothing to fold.
			if (list.filtering) return $.model
			const key = sectionKey(list.type, id)
			const next = {
				...view,
				collapsed: view.collapsed.includes(key)
					? without(view.collapsed, [key])
					: [...view.collapsed, key],
			}
			return $.evolve({ view: next, picked: null }).run(
				SaveContentView.make({ ...at($.props), view: next }),
			)
		},
		ClickedNewGroup: ($) => {
			if ($.model.groupPending !== null) return $.model
			const { list, selected } = shownOf($)
			return $.evolve({ groupPending: 'creating' }).run(
				changeGroups(
					$.props,
					GroupChange.Create({
						projectType: engineType(list.type),
						name: newGroupName(list.groups, (number) =>
							$.reads.intl.formatMessage(groupingMessages.defaultName, { number }),
						),
						itemKeys: itemKeys(selected),
					}),
				),
			)
		},
		ClickedUngroup: ($) => {
			if ($.model.groupPending !== null) return $.model
			const { list, selected } = shownOf($)
			const grouped = new Set(list.groups.flatMap((group) => group.itemKeys))
			return $.evolve({ groupPending: 'ungrouping' }).run(
				changeGroups(
					$.props,
					GroupChange.Move({
						projectType: engineType(list.type),
						itemKeys: itemKeys(selected).filter((key) => grouped.has(key)),
						groupId: null,
					}),
				),
			)
		},
		RenamedGroup: ($, { groupId, name }) => {
			const trimmed = name.trim()
			const group = shownOf($).list.groups.find((each) => each.id === groupId)
			return trimmed === '' || trimmed === group?.name
				? $.model
				: $.run(changeGroups($.props, GroupChange.Rename({ groupId, name: trimmed })))
		},
		StartedRename: ($, { groupId }) =>
			$.evolve({ renaming: (renaming) => (renaming === groupId ? null : renaming) }),
		ShiftedGroup: ($, { groupId, by }) => {
			const { list } = shownOf($)
			const groupIds = shiftGroup(list.groups, groupId, by)
			return groupIds === null
				? $.model
				: $.run(
						changeGroups(
							$.props,
							GroupChange.Order({ projectType: engineType(list.type), groupIds }),
						),
					)
		},
		MovedRows: ($, { paths, section }) => {
			const { list } = shownOf($)
			return $.run(
				changeGroups(
					$.props,
					GroupChange.Move({
						projectType: engineType(list.type),
						itemKeys: itemKeys(list.items.filter(({ row }) => paths.includes(row.path))),
						groupId: section === UNGROUPED ? null : section,
					}),
				),
			)
		},
		ClickedDeleteGroup: ($, { groupId, name }) => {
			const { list } = shownOf($)
			const held = list.groups.find((group) => group.id === groupId)?.itemKeys ?? []
			return list.items.some(({ row }) => held.includes(itemKey(row)))
				? $.evolve({ deletingGroup: { open: true, groupId, name } })
				: $.run(changeGroups($.props, GroupChange.Delete({ groupId })))
		},
		ConfirmedDeleteGroup: ($) => {
			const { groupId } = $.model.deletingGroup
			return $.evolve({ deletingGroup: (deleting) => ({ ...deleting, open: false }) }).run(
				changeGroups($.props, GroupChange.Delete({ groupId })),
			)
		},
		ClosedDeleteGroup: ($) =>
			$.evolve({ deletingGroup: (deleting) => ({ ...deleting, open: false }) }),
		FinishedGroupChange: ($, { change, created }) => {
			const { view, list } = shownOf($)
			if (change._tag === 'Create' && created !== null) {
				const type = change.projectType === 'shaderpack' ? 'shader' : change.projectType
				const next = inCustomGroups(view, type)
				return $.evolve({
					view: next,
					groupPending: null,
					selected: [],
					createdGroups: (ids) => (list.filtering ? [...ids, created.id] : ids),
					renaming: type === list.type ? created.id : null,
				}).run(SaveContentView.make({ ...at($.props), view: next }))
			}
			if (change._tag === 'Move' && $.model.groupPending === 'ungrouping') {
				const next = inCustomGroups(view, list.type)
				return $.evolve({ view: next, groupPending: null, selected: [] }).run(
					SaveContentView.make({ ...at($.props), view: next }),
				)
			}
			return $.model
		},
		FailedGroupChange: ($, { reason }) =>
			$.evolve({ groupPending: null }).send(
				Notifications,
				failed($.reads.intl.formatMessage(commonMessages.errorNotificationTitle), reason),
			),

		ClickedUpload: ($, { type }) =>
			$.evolve({ addMenuOpen: false }).run(
				HtmlFiles.pick(({ files }) => ContentMessage.ChoseFiles({ files }), {
					multiple: true,
					accept: $.props.where._tag === 'Core' ? [UPLOADED[type]] : undefined,
				}),
			),
		ChoseFiles: ($, { files }) =>
			files.length === 0
				? $.model
				: $.run(
						CheckFiles.make({
							where: $.props.where,
							sandbox: valueOf($.queries.instance, null)?.sandbox.mode ?? null,
							files,
						}),
					),
		CheckedFiles: ($, { files, unknown, offerSandbox }) =>
			unknown.length === 0
				? $.run(UploadContent.make({ ...at($.props), files, sandbox: false }))
				: $.evolve({ uploading: { open: true, files, unknown, offerSandbox, sandbox: false } }),
		ConfirmedUnknownFile: ($, { dontShowAgain }) => {
			const next = $.evolve({
				uploading: ({ files, unknown, ...uploading }) =>
					dontShowAgain
						? { ...uploading, files: [...files, ...unknown], unknown: unknown.slice(0, 1) }
						: { ...uploading, files: [...files, ...unknown.slice(0, 1)], unknown },
			})
			return dontShowAgain ? next.run(StopWarning.make({})) : next
		},
		ClickedSandbox: ($) =>
			$.evolve({
				uploading: ({ files, unknown, ...uploading }) => ({
					...uploading,
					files: [...files, ...unknown.slice(0, 1)],
					unknown,
					sandbox: true,
					offerSandbox: false,
				}),
			}),
		ClosedUnknownFile: ($) => {
			const { files, unknown, sandbox } = $.model.uploading
			if (unknown.length > 1)
				return $.evolve({
					uploading: (uploading) => ({ ...uploading, unknown: unknown.slice(1) }),
				})
			const next = $.evolve({ uploading: (uploading) => ({ ...uploading, open: false }) })
			return files.length === 0
				? next
				: next.run(UploadContent.make({ ...at($.props), files, sandbox }))
		},
		FinishedChange: ($, { paths }) => {
			const after = $.model.disableAfter
			return after === null || !isRemovalOf(after, paths)
				? $.evolve(ended(paths))
				: $.evolve({
						...ended(paths),
						...retain(...after.paths),
						busy: (busy) => [...without(busy, paths), ...after.paths],
						disableAfter: null,
					}).run(ChangeContent.make({ ...at($.props), paths: after.paths, change: 'disable' }))
		},
		FailedChange: ($, { paths, failed: left, change, reason }) => {
			const [path = ''] = left
			const name = shownOf($).entries.find(({ row }) => row.path === path)?.title ?? path
			return $.evolve({
				...endedWithout($.model.bulk, paths, left),
				disableAfter: (after) => (isRemovalOf(after, paths) ? null : after),
			}).send(Notifications, failed(failedTitle($, change, paths, name), reason))
		},
		FileInUse: ($, { paths, failed: left, change, path }) => {
			const name = shownOf($).entries.find(({ row }) => row.path === path)?.title ?? path
			return $.evolve({
				...endedWithout($.model.bulk, paths, left),
				disableAfter: (after) => (isRemovalOf(after, paths) ? null : after),
			}).send(
				Notifications,
				failed(failedTitle($, change, paths, name), heldFile($.props.where, name)),
			)
		},
		FinishedUpload: ($, { names }) => {
			const t = $.reads.intl.formatMessage
			const [name] = names
			return $.props.where._tag === 'Core' || name === undefined
				? $.model
				: $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: t(messages.uploaded),
								text:
									names.length === 1
										? t(messages.uploadedOne, { name })
										: t(messages.uploadedMany, { count: names.length }),
								type: 'success',
							},
						}),
					)
		},
		FailedUpload: ($, { reason }) =>
			$.send(
				Notifications,
				failed(
					$.reads.intl.formatMessage(
						$.props.where._tag === 'Core'
							? messages.uploadFailed
							: commonMessages.errorNotificationTitle,
					),
					reason,
				),
			),
		Ignored: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const { where, instanceId } = h.props
		const { instance, entries, list, selected } = shownOf({
			props: h.props,
			model,
			queries: h.queries,
		})
		const refused = h.props.busy
		const locked =
			refused !== undefined || isInstalling(instance, valueOf(h.queries.runs, []), instanceId)
		const cannotAdd = instance?.contentLocked === true ? t(messages.locked) : undefined
		const removing = {
			count: model.removing.paths.length,
			itemType: formatContentTypeSentence(t, list.type, model.removing.paths.length),
		}
		const provided =
			h.props.provided === true ||
			valueOf(h.queries.linked, null) !== null ||
			(where._tag === 'Local' &&
				(memberShareOf(instance) !== null || instance?.link?._tag === 'ImportedModpack'))
		const instanceSearch =
			where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
		const linksOf = (entry: ContentEntry): RowLinks => {
			const { project, version } = entry
			return {
				project:
					project &&
					AppRoute.Description.href({ params: { id: project.id }, search: instanceSearch }),
				version:
					project &&
					version &&
					AppRoute.Version.href({
						params: { id: project.id, version: version.id },
						search: instanceSearch,
					}),
				switchTarget: switchTargetOf(entry, instance),
			}
		}
		const browseHref = AppRoute.Browse.href({
			params: { projectType: list.type },
			search: instanceSearch,
		})
		const refreshing = h.isRunning(RefreshUpdates)
		const addDisabled = locked || cannotAdd !== undefined
		const addButtons = (browse: string) => [
			Tooltip(h, {
				key: 'upload',
				text: refused ?? cannotAdd,
				trigger: Button(h, { size: 'lg', disabled: addDisabled })
					.on('click', ContentMessage.ClickedUpload({ type: list.type }))
					.children(FolderOpenIcon(h).attr('aria-hidden', 'true'), t(messages.uploadFiles)),
			}),
			Tooltip(h, {
				key: 'browse',
				text: refused ?? cannotAdd,
				trigger: ButtonLink(h, {
					href: browseHref,
					type: 'colored',
					color: 'brand',
					size: 'lg',
					disabled: addDisabled,
				}).children(CompassIcon(h).attr('aria-hidden', 'true'), browse),
			}),
		]

		const titlesOf = (paths: ReadonlyArray<string>) =>
			paths.flatMap((path) => entries.find(({ row }) => row.path === path)?.title ?? []).join(', ')
		const backupName = (paths: ReadonlyArray<string>) => {
			const titles = titlesOf(paths)
			return titles === '' ? 'Before deletion' : `Before deletion (${titles})`
		}
		const listed = (path: string) => {
			const entry = entries.find(({ row }) => row.path === path)
			if (entry === undefined) return []
			const links = linksOf(entry)
			return [
				{
					key: path,
					content: {
						...summarize(entry, intl),
						projectHref: links.project,
						versionHref: links.version,
					},
				},
			]
		}
		const needing = model.removingNeeded.dependents
		const needed = [...new Set(needing.flatMap(({ needs }) => needs))]

		return FileDrop(h, {
			key: 'drop',
			// Modrinth takes files dropped anywhere on an instance's tab, but not a modpack.
			props: { multiple: true, disabled: where._tag === 'Core' || addDisabled },
			onEmit: {
				Picked: ({ files }) =>
					ContentMessage.ChoseFiles({
						files: files.filter(({ name }) => !name.toLowerCase().endsWith('.mrpack')),
					}),
				Rejected: () => ContentMessage.Ignored(),
			},
			view: (drop) =>
				drop.root(h.div.class('flex flex-col gap-4 pb-6')).children(
					where._tag === 'Core' && h.children.linkedCard(),
					ReadyTransition(h, {
						key: 'ready',
						pending:
							AsyncResult.isInitial(h.queries.content) ||
							AsyncResult.isInitial(h.queries.view) ||
							AsyncResult.isInitial(h.queries.groups),
						content: h.div.class('flex flex-col gap-4').children(
							where._tag === 'Local' && h.children.sharedCard(),
							where._tag === 'Local' && h.children.linkedCard(),
							AsyncResult.match(h.queries.content, {
								onInitial: () => h.div,
								onFailure: ({ cause }) =>
									LoadFailed(
										h,
										intl,
										where,
										t(messages.failedToLoad),
										cause,
										ContentMessage.ClickedRetry(),
									),
								onSuccess: () =>
									entries.length === 0
										? EmptyState(h, {
												icon: BoxIcon,
												heading: t(
													provided ? messages.noExtraContentInstalled : messages.noContentInstalled,
												),
												description: t(messages.emptyHint),
												actions: addButtons(t(messages.browseContent)),
											})
										: h.div.class('flex flex-col gap-4').children(
												provided &&
													h.span
														.class('text-2xl font-semibold leading-8 text-contrast')
														.children(t(messages.additionalContent)),
												ContentToolbar(h, {
													intl,
													list,
													browseHref,
													locked,
													refused,
													cannotAdd,
													addMenuOpen: model.addMenuOpen,
													updates: updatesOf(entries, instance),
													refreshing,
													creatingGroup: model.groupPending === 'creating',
													wraps: where._tag === 'Core',
												}),
												list.items.length === 0
													? EmptyState(h, {
															icon: getProjectTypeIcon(list.type),
															heading: t(messages.noTypeInstalled, { contentType: list.type }),
															description: t(messages.typeHint, { contentType: list.type }),
															actions: addButtons(
																t(messages.browseType, { contentType: list.type }),
															),
														})
													: ContentTable(h, {
															intl,
															list,
															linksOf,
															menus: where._tag === 'Local',
															locked,
															refused,
															selected: selected.map(({ row }) => row.path),
															// A server's rows stay as they are while a change saves.
															busy: where._tag === 'Local' ? model.busy : [],
															installing: where._tag === 'Local' ? model.installing : [],
															menuOpen: model.menuOpen,
															stuck: model.stuck,
															renaming: model.renaming,
														}),
												(selected.length > 0 || model.bulk !== null) &&
													ContentSelectionBar(h, {
														intl,
														selected,
														updates: updatesOf(selected, instance),
														bulk: model.bulk,
														done: model.bulk === null ? 0 : changedBy(model.bulk, entries),
														locked,
														refused,
														groupable: list.groupable,
														grouped: selected.some(({ row }) =>
															list.groups.some((group) => group.itemKeys.includes(itemKey(row))),
														),
														groupPending: model.groupPending,
													}),
											),
							}),
						),
					}),
					h.children.updateAll(),
					h.children.switchVersion(),
					ConfirmSide(h, {
						intl,
						...model.changingSide,
						disabled: locked,
						onConfirm: ContentMessage.ConfirmedSide(),
						onClose: ContentMessage.ClosedSide(),
					}),
					ConfirmDelete(h, {
						key: 'remove',
						intl,
						open: model.removing.open,
						header: t(messages.deleteHeader, removing),
						body: h.div.class('flex flex-col gap-6').children(
							Admonition(h, {
								type: 'warning',
								header: t(messages.deleteWarning),
								body: t(messages.deleteWarningBody),
							}).class('shadow-none'),
							InlineBackup(h, {
								key: `backup:${model.removing.opening}`,
								props: {
									of:
										where._tag === 'Core'
											? { _tag: 'Server', coreId: where.coreId, serverId: instanceId }
											: { _tag: 'Instance', instanceId, name: instance?.name ?? '' },
									name: backupName(model.removing.paths),
									shiftSkips: true,
								},
								onEmit: { Busy: ({ busy }) => ContentMessage.ChangedBackup({ running: busy }) },
							}),
						),
						confirmLabel: t(messages.deleteCount, removing),
						warning: true,
						disabled: locked || model.removing.backingUp,
						onConfirm: ContentMessage.ConfirmedRemove(),
						onClose: ContentMessage.ClosedRemove(),
					}),
					ContentDependencyWarningModal(h, {
						key: 'remove-needed',
						intl,
						open: model.removingNeeded.open,
						deleting: needed.flatMap(listed),
						dependents: needing.flatMap(({ path, needs }) =>
							listed(path).map((item) => ({
								...item,
								needs: needs.flatMap(
									(need) => entries.find(({ row }) => row.path === need)?.title ?? [],
								),
							})),
						),
						itemType: formatContentTypeSentence(t, list.type, needed.length),
						disableDependents: model.removingNeeded.disableDependents,
						backup: InlineBackup(h, {
							key: `needed-backup:${model.removingNeeded.opening}`,
							props: {
								of: { _tag: 'Instance', instanceId, name: instance?.name ?? '' },
								name: backupName(model.removingNeeded.paths),
								shiftSkips: false,
							},
							onEmit: { Busy: ({ busy }) => ContentMessage.ChangedNeededBackup({ running: busy }) },
						}),
						disabled: locked || model.removingNeeded.backingUp,
						onDisableDependents: (value) => ContentMessage.ToggledDisableDependents({ value }),
						onConfirm: ContentMessage.ConfirmedRemoveNeeded(),
						onClose: ContentMessage.ClosedRemoveNeeded(),
					}),
					UnknownFileWarningModal(h, {
						key: 'unknown-file',
						props: {
							open: model.uploading.open,
							mode: 'mod',
							fileName: model.uploading.unknown[0]?.name ?? '',
							externalFiles: [],
							offerSandbox: model.uploading.offerSandbox,
						},
						onEmit: {
							Continue: ({ dontShowAgain }) =>
								ContentMessage.ConfirmedUnknownFile({ dontShowAgain }),
							Sandbox: () => ContentMessage.ClickedSandbox(),
							Hide: () => ContentMessage.ClosedUnknownFile(),
						},
					}),
					ConfirmDelete(h, {
						key: 'delete-group',
						intl,
						open: model.deletingGroup.open,
						header: t(groupingMessages.deleteGroup),
						body: h.p
							.class('m-0 max-w-[35rem]')
							.children(t(messages.deleteGroupDescription, { name: model.deletingGroup.name })),
						confirmLabel: t(groupingMessages.deleteGroup),
						onConfirm: ContentMessage.ConfirmedDeleteGroup(),
						onClose: ContentMessage.ClosedDeleteGroup(),
					}),
				),
		})
	},
})

export const ContentList = ContentListNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceInfo.layer,
			Workflows.layer,
			WatchClientSettings.layer,
			InstanceContent.layer,
			LinkedModpack.layer,
			ContentGroups.layer,
			KeptContentView.layer,
			GetProject.layer,
			GetVersion.layer,
			GetTeamMembers.layer,
			GetOrganization.layer,
			ChangeContent.layer,
			ChangeContentGroups.layer,
			CheckFiles.layer,
			RefreshUpdates.layer,
			RetryContent.layer,
			SaveContentView.layer,
			SetSides.layer,
			ShowFile.layer,
			ShowTab.layer,
			StopWarning.layer,
			UploadContent.layer,
		),
	),
)
