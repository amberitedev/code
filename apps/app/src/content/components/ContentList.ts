import type { ContentGroup, ContentRow, Instance, WorkflowRun } from '@amberite/contracts/engine'
import type { Project, TeamMember, Version } from '@amberite/contracts/modrinth'
import { ContentGroups } from '@amberite/client-runtime/queries/content/ContentGroups'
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
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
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
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html, HtmlFiles } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import {
	ChangeContent,
	ChangeContentGroups,
	CopyLink,
	RefreshUpdates,
	SetSides,
	ShowTab,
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
	heldFile,
	type Names,
	projectIds,
	toEntry,
	versionIds,
} from '../content.ts'
import { KeptContentView, SaveContentView } from '../kept-view.ts'
import { ContentMessage, SideQuestion } from '../message.ts'
import { messages } from '../messages.ts'
import { sidesToRestore, sideWarning } from '../sides.ts'
import { ConfirmDelete } from './ConfirmDelete.ts'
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
}): Names => ({
	projects: loaded(queries.projects),
	versions: loaded(queries.versions),
	teams: loaded(queries.teams),
})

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

/** Starts removing `paths`. */
const removed = (paths: ReadonlyArray<string>, type: ContentType) => ({
	busy: (busy: ReadonlyArray<string>) => [...busy, ...paths],
	selected: (selected: ReadonlyArray<string>) => without(selected, paths),
	bulk: (bulk: BulkChange | null) =>
		paths.length > 1 ? { change: 'remove' as const, paths, type } : bulk,
})

/** Starts a change that keeps the file listed whatever is filtered. */
const changed = (path: string) => ({
	busy: (busy: ReadonlyArray<string>) => [...busy, path],
	retained: (retained: ReadonlyArray<string>) => [...retained, path],
})

const isBulkOn = (bulk: BulkChange | null, paths: ReadonlyArray<string>) =>
	bulk?.paths.every((path) => paths.includes(path)) === true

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
	removing: Schema.Struct({ open: Schema.Boolean, paths: Schema.Array(Schema.String) }),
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

/** What the list shows now, for the view and for what a message acts on. */
const shownOf = ({ props, model, queries }: Shown) => {
	const instance = valueOf(queries.instance, null)
	const names = namesOf(queries)
	const member = instance?.sharedInstance?.role === 'member'
	const entries = valueOf(queries.content, []).map((row) => toEntry(row, names, member))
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
		names,
		entries,
		view,
		list,
		/** The picks the search and filters still show. Bulk actions leave the others alone. */
		selected: list.shown.filter(({ row }) => model.selected.includes(row.path)),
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

/** The files of `entries` with an update, as Update all lists them. */
const updatesOf = (entries: ReadonlyArray<ContentEntry>, names: Names) =>
	entries.flatMap(({ row, title, project, version, update }) =>
		update === null
			? []
			: [
					{
						path: row.path,
						title,
						iconUrl: project?.iconUrl ?? null,
						current: version?.versionNumber ?? row.file_name,
						// The engine's update stands even when Modrinth's version lookup failed.
						next: names.versions.get(update)?.versionNumber ?? update,
						versionId: update,
					},
				],
	)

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
							AsyncResult.isSuccess(result) ? [result.value.team] : [],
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
		removing: { ...model.removing, open: false },
		changingSide: { ...model.changingSide, open: false },
		deletingGroup: { ...model.deletingGroup, open: false },
	}),
	// Bound so a run they start outlives a re-render that moves them, such as the lock appearing.
	children: ($) => {
		const { where, instanceId } = $.props
		const linked = AsyncResult.isSuccess($.queries.linked) ? $.queries.linked.value : null
		const instance = AsyncResult.isSuccess($.queries.instance) ? $.queries.instance.value : null
		const lock = lockOf(
			instance,
			AsyncResult.isSuccess($.queries.runs) ? $.queries.runs.value : [],
			instanceId,
		)
		const share = where._tag === 'Local' ? memberShareOf(instance) : null
		return {
			sharedCard:
				share !== null &&
				instance !== null &&
				Component.child(SharedContentCard, {
					props: {
						instanceId,
						name: instance.name,
						iconPath: instance.iconPath,
						share,
						updating: lock === messages.installing,
					},
					onEmit: { OpenedInstallation: () => ContentMessage.ClickedInstallation() },
				}),
			linkedCard:
				share === null &&
				linked !== null &&
				Component.child(LinkedModpackCard, {
					props: {
						where,
						instanceId,
						name: instance?.name ?? '',
						linked,
						updating: lock === messages.installing,
						// A friend's or a server project's modpack only changes with theirs.
						canSwitch:
							where._tag === 'Core' ||
							(instance?.link?._tag === 'ModrinthModpack' && !instance.contentLocked),
					},
					onEmit: { OpenedInstallation: () => ContentMessage.ClickedInstallation() },
				}),
			updateAll: Component.child(UpdateAllModal, {
				props: { open: $.model.updatingAll, where, instanceId, items: $.model.updateItems },
				onEmit: { Closed: () => ContentMessage.ClosedUpdateAll() },
			}),
			switchVersion: Component.child(SwitchVersionModal, {
				props: { where, instanceId, target: $.model.switching },
				onEmit: {
					Closed: () => ContentMessage.ClosedSwitchVersion(),
					PickedPack: () => undefined,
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
		removing: { open: false, paths: [] },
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
			$.evolve({
				busy: (busy) => [...busy, ...paths],
				retained: (retained) =>
					change === 'enable' || change === 'disable' ? [...retained, ...paths] : retained,
			}).run(ChangeContent.make({ ...at($.props), paths, change })),
		ClickedSide: ($, { path, side, enabled }) => {
			const entry = shownOf($).entries.find(({ row }) => row.path === path)
			const warning = entry === undefined ? null : sideWarning(entry, side, enabled)
			return entry !== undefined && warning !== null
				? $.evolve({
						changingSide: {
							open: true,
							question: { path, side, enabled, warning, title: entry.title },
						},
					})
				: $.evolve(changed(path)).run(
						SetSides.make({ ...at($.props), path, sides: [{ side, enabled }] }),
					)
		},
		ClosedSide: ($) => $.evolve({ changingSide: (changing) => ({ ...changing, open: false }) }),
		ConfirmedSide: ($) => {
			const { path, side, enabled } = $.model.changingSide.question
			return $.evolve({
				...changed(path),
				changingSide: (changing) => ({ ...changing, open: false }),
			}).run(SetSides.make({ ...at($.props), path, sides: [{ side, enabled }] }))
		},
		RestoredSides: ($, { path }) => {
			const entry = shownOf($).entries.find(({ row }) => row.path === path)
			return entry === undefined
				? $.model
				: $.evolve(changed(path)).run(
						SetSides.make({
							...at($.props),
							path,
							sides: sidesToRestore(entry).map((side) => ({ side, enabled: true })),
						}),
					)
		},
		FailedSides: ($, { path, reason }) => {
			const name = shownOf($).entries.find(({ row }) => row.path === path)?.title ?? path
			return $.evolve(ended([path])).send(
				Notifications,
				failed($.reads.intl.formatMessage(messages.sidesFailed, { name }), reason),
			)
		},
		ClickedBulkChange: ($, { paths, change }) =>
			$.evolve({
				busy: (busy) => [...busy, ...paths],
				selected: [],
				bulk: { change, paths, type: shownOf($).list.type },
			}).run(ChangeContent.make({ ...at($.props), paths, change })),
		ClickedRemove: ($, { paths, immediately }) =>
			immediately
				? $.evolve(removed(paths, shownOf($).list.type)).run(
						ChangeContent.make({ ...at($.props), paths, change: 'remove' }),
					)
				: $.evolve({ removing: { open: true, paths } }),
		ClosedRemove: ($) => $.evolve({ removing: (removing) => ({ ...removing, open: false }) }),
		ConfirmedRemove: ($) => {
			const { paths } = $.model.removing
			return $.evolve({
				...removed(paths, shownOf($).list.type),
				removing: { open: false, paths },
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
		ClickedInstallation: ($) => $.emit(ContentListEvents.OpenedInstallation()),
		ClickedRefresh: ($) => $.evolve({ retained: [] }).run(RefreshUpdates.make(at($.props))),
		ClickedUpdateAll: ($, { items }) => $.evolve({ updatingAll: true, updateItems: items }),
		ClosedUpdateAll: ($) => $.evolve({ updatingAll: false }),
		ClickedSwitchVersion: ($, { target }) => $.evolve({ switching: target }),
		ClosedSwitchVersion: ($) => $.evolve({ switching: null }),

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

		ClickedUpload: ($) =>
			$.evolve({ addMenuOpen: false }).run(
				HtmlFiles.pick(({ files }) => ContentMessage.ChoseFiles({ files }), { multiple: true }),
			),
		ChoseFiles: ($, { files }) =>
			files.length === 0 ? $.model : $.run(UploadContent.make({ ...at($.props), files })),
		FinishedChange: ($, { paths }) => $.evolve(ended(paths)),
		FailedChange: ($, { paths, failed: left, reason }) =>
			$.evolve(endedWithout($.model.bulk, paths, left)).send(
				Notifications,
				failed($.reads.intl.formatMessage(messages.changeFailed), reason),
			),
		FileInUse: ($, { paths, failed: left, path }) => {
			const title = shownOf($).entries.find(({ row }) => row.path === path)?.title ?? path
			return $.evolve(endedWithout($.model.bulk, paths, left)).send(
				Notifications,
				failed($.reads.intl.formatMessage(messages.changeFailed), heldFile($.props.where, title)),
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
			$.send(Notifications, failed($.reads.intl.formatMessage(messages.changeFailed), reason)),
		Ignored: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const { where, instanceId } = h.props
		const { instance, names, entries, list, selected } = shownOf({
			props: h.props,
			model,
			queries: h.queries,
		})
		const lock = lockOf(instance, valueOf(h.queries.runs, []), instanceId)
		const lockText = lock === null ? h.props.busy : t(lock)
		const locked = lockText !== undefined
		const removing = {
			count: model.removing.paths.length,
			itemType: formatContentTypeSentence(t, list.type, model.removing.paths.length),
		}
		const provided =
			h.props.provided === true ||
			valueOf(h.queries.linked, null) !== null ||
			(where._tag === 'Local' && memberShareOf(instance) !== null)
		const instanceSearch =
			where._tag === 'Core' ? { i: instanceId, core: where.coreId } : { i: instanceId }
		const linksOf = ({ row, title, project, version, type }: ContentEntry): RowLinks => ({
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
			switchTarget:
				instance === null || project === undefined || row.version_id === null
					? undefined
					: {
							path: row.path,
							projectId: project.id,
							versionId: row.version_id,
							title,
							iconUrl: project.iconUrl ?? null,
							gameVersion: instance.gameVersion,
							loader: type === 'mod' && instance.loader !== 'vanilla' ? instance.loader : null,
						},
		})
		const browseHref = AppRoute.Browse.href({
			params: { projectType: list.type },
			search: instanceSearch,
		})
		const refreshing = h.isRunning(RefreshUpdates)
		const addButtons = (browse: string) => [
			Button(h, { type: 'outlined', size: 'lg', disabled: locked })
				.attr('title', lockText)
				.on('click', ContentMessage.ClickedUpload())
				.children(FolderOpenIcon(h).attr('aria-hidden', 'true'), t(messages.uploadFiles)),
			ButtonLink(h, {
				href: browseHref,
				type: 'colored',
				color: 'brand',
				size: 'lg',
				disabled: locked,
			})
				.attr('title', lockText)
				.children(CompassIcon(h).attr('aria-hidden', 'true'), browse),
		]

		return h.div.class('flex flex-col gap-4 pb-6').children(
			lock !== null &&
				h.props.busy === undefined &&
				Admonition(h, { type: 'info', header: t(messages.readOnly), body: t(lock) }),
			h.children.sharedCard(),
			h.children.linkedCard(),
			ReadyTransition(h, {
				key: 'ready',
				pending:
					AsyncResult.isInitial(h.queries.content) ||
					AsyncResult.isInitial(h.queries.view) ||
					AsyncResult.isInitial(h.queries.groups),
				content: AsyncResult.match(h.queries.content, {
					onInitial: () => h.p.class('text-secondary').children(t(messages.loading)),
					onFailure: ({ cause }) => LoadFailed(h, intl, where, t(messages.failedToLoad), cause),
					onSuccess: () =>
						entries.length === 0
							? EmptyState(h, {
									icon: BoxIcon,
									heading: t(
										provided ? messages.noExtraContentInstalled : messages.noContentInstalled,
									),
									description: t(messages.emptyHint),
									actions: [
										...addButtons(t(messages.browseContent)),
										// Refresh finds a pack's own update, and data packs copied into a server's world,
										// which the Core does not watch.
										(provided || where._tag === 'Core') &&
											Button(h, { type: 'outlined', size: 'lg', disabled: refreshing })
												.on('click', ContentMessage.ClickedRefresh())
												.children(
													RefreshCwIcon(h).attr('aria-hidden', 'true'),
													t(commonMessages.refreshButton),
												),
									],
								})
							: h.div.class('flex flex-col gap-4').children(
									provided &&
										h.span
											.class('text-2xl font-semibold leading-8 text-contrast')
											.children(t(messages.additionalContent)),
									entries.some((entry) => entry.managed) &&
										Admonition(h, { type: 'info', body: t(messages.managed) }),
									ContentToolbar(h, {
										intl,
										list,
										browseHref,
										lock: lockText,
										addMenuOpen: model.addMenuOpen,
										updates: updatesOf(entries, names),
										refreshing,
										creatingGroup: model.groupPending === 'creating',
									}),
									list.items.length === 0
										? EmptyState(h, {
												icon: getProjectTypeIcon(list.type),
												heading: t(messages.noTypeInstalled, { contentType: list.type }),
												description: t(messages.typeHint, { contentType: list.type }),
												actions: addButtons(t(messages.browseType, { contentType: list.type })),
											})
										: ContentTable(h, {
												intl,
												list,
												linksOf,
												readOnly: locked,
												selected: selected.map(({ row }) => row.path),
												busy: model.busy,
												stuck: model.stuck,
												renaming: model.renaming,
											}),
									(selected.length > 0 || model.bulk !== null) &&
										ContentSelectionBar(h, {
											intl,
											selected,
											updates: updatesOf(selected, names),
											bulk: model.bulk,
											lock: lockText,
											groupable: list.groupable,
											grouped: selected.some(({ row }) =>
												list.groups.some((group) => group.itemKeys.includes(itemKey(row))),
											),
											groupPending: model.groupPending,
										}),
								),
				}),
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
				body: Admonition(h, {
					type: 'warning',
					header: t(messages.deleteWarning),
					body: t(messages.deleteWarningBody),
				}),
				confirmLabel: t(messages.deleteCount, removing),
				warning: true,
				onConfirm: ContentMessage.ConfirmedRemove(),
				onClose: ContentMessage.ClosedRemove(),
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
		)
	},
})

export const ContentList = ContentListNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			InstanceInfo.layer,
			Workflows.layer,
			InstanceContent.layer,
			LinkedModpack.layer,
			ContentGroups.layer,
			KeptContentView.layer,
			GetProject.layer,
			GetVersion.layer,
			GetTeamMembers.layer,
			ChangeContent.layer,
			ChangeContentGroups.layer,
			RefreshUpdates.layer,
			SaveContentView.layer,
			SetSides.layer,
			ShowTab.layer,
			UploadContent.layer,
		),
	),
)
