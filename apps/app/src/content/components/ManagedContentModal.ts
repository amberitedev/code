import type { Instance } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import {
	InstanceInfo,
	LinkedModpackContent,
	type ManagedContentItem,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { JoinPreview, NotInstalledContent } from '@amberite/client-runtime/queries/sharing'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ListToolbar } from '@amberite/ui/components/base/ListToolbar'
import { TypeTabs } from '@amberite/ui/components/base/TypeTabs'
import { SortMenu } from '@amberite/ui/components/base/SortMenu'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { getProjectTypeIcon } from '@amberite/ui/utils/auto-icons'
import { commonMessages, getProjectTypeTitleMessage } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import LockOpenIcon from '@modrinth/assets/icons/lock-open.svg?view'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { AppRoute } from '../../routes.ts'
import { readPreferences } from '../../servers/preferences.ts'
import { ChangeContent, CopyLink, SetSides, ShowFile } from '../commands.ts'
import { DEFAULT_SORT } from '../content-view.ts'
import {
	type ContentEntry,
	ContentFilters,
	type ContentType as ContentTypeName,
	ContentSort,
	ContentType,
	heldFile,
	isOn,
	filterOptions,
	offeredFilters,
	passesFilters,
	searchEntries,
	sortEntries,
	sortFields,
	toManagedEntry,
} from '../content.ts'
import { ContentMessage, SideQuestion } from '../message.ts'
import { messages as contentMessages, stateLabels } from '../messages.ts'
import { type ContentSide, sidesOf, sidesToRestore, sideWarning } from '../sides.ts'
import { SIDES_LAYOUT } from './ContentRow.ts'
import { ContentSummary, ContentVersion, summarize } from './ContentSummary.ts'
import { filterCategories, sortChoices } from './ContentToolbar.ts'
import { ConfirmSide, EnabledFor, EnabledForHeader } from './EnabledFor.ts'
import { SwitchTarget, SwitchVersionModal } from './SwitchVersionModal.ts'

const messages = defineMessages({
	search: {
		id: 'instances.managed-content-modal.search-placeholder',
		defaultMessage: 'Search {count, number} {count, plural, one {project} other {projects}}',
	},
	loading: {
		id: 'instances.managed-content-modal.loading',
		defaultMessage: 'Loading content...',
	},
	emptyTitle: {
		id: 'instances.managed-content-modal.empty-title',
		defaultMessage: 'No content found',
	},
	emptyDescription: {
		id: 'instances.managed-content-modal.empty-description',
		defaultMessage: 'This source does not include any managed content.',
	},
	noResults: {
		id: 'instances.managed-content-modal.no-results',
		defaultMessage: 'No projects match your search.',
	},
	failedOnServer: {
		id: 'hosting.content.failed-to-load-modpack-content',
		defaultMessage: 'Failed to load modpack content',
	},
	frozen: {
		id: 'content.card.frozen',
		defaultMessage: 'This project is locked to its current version until unfrozen.',
	},
	freezeContent: { id: 'app.instance.mods.freeze-content', defaultMessage: 'Freeze version' },
	unfreezeContent: { id: 'app.instance.mods.unfreeze-content', defaultMessage: 'Unfreeze version' },
	pleaseWait: { id: 'content.enabled-for.please-wait', defaultMessage: 'Please wait' },
})

const Message = UiSchema.TaggedEnum({
	Searched: { search: Schema.String },
	SelectedType: { type: ContentType },
	PickedSort: { sort: ContentSort },
	ChangedFilter: { type: ContentType, key: Schema.String, values: Schema.Array(Schema.String) },
	Toggled: { path: Schema.String, enabled: Schema.Boolean },
	ClickedSide: { path: Schema.String, side: SideQuestion.fields.side, enabled: Schema.Boolean },
	ConfirmedSide: {},
	ClosedSide: {},
	Changed: { path: Schema.String },
	FailedChange: { path: Schema.String, sides: Schema.Boolean, reason: Schema.String },
	FailedLoad: { reason: Schema.String },
	ToggledMenu: { path: Schema.String, open: Schema.Boolean },
	ClickedSwitch: { target: SwitchTarget },
	ClosedSwitch: {},
	ClickedFreeze: { path: Schema.String, locked: Schema.Boolean },
	ClickedShowFile: { path: Schema.String },
	FailedShow: { reason: Schema.String },
	StartedSwitch: { paths: Schema.Array(Schema.String) },
	SettledSwitch: { paths: Schema.Array(Schema.String) },
	ClickedCopyLink: { url: Schema.String },
	Ignored: {},
	Hid: {},
})

const ManagedContentModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const failure = (title: string, text: string) =>
	NotificationChange.Added({ notification: { title, text, type: 'error' } })

/** The icon of each type in the footer, as Modrinth has only three. */
const footerIcon = (type: ContentTypeName) =>
	type === 'resourcepack' || type === 'shader' ? getProjectTypeIcon(type) : BoxIcon

/** What can be done to an instance's files here, from what the instance is. */
const changesOf = (instance: Instance | null) => {
	const link = instance?.link?._tag
	const fixed =
		instance === null || instance.contentLocked || instance.sharedInstance?.role === 'member'
	const server = link === 'ServerProject' || link === 'ServerProjectModpack'
	return { toggles: !fixed && !server, freezes: !fixed }
}

const PLAIN_LAYOUT = {
	columns: 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-4 px-6',
	wideOnly: 'flex',
	row: 'h-[74px]',
}

const Source = Schema.TaggedUnion({
	/** The modpack this instance follows. */
	Modpack: { where: Where, instanceId: Schema.String },
	/** A share or modpack that is not installed here. */
	NotInstalled: {
		versionIds: JoinPreview.fields.contentVersionIds,
		externalFiles: JoinPreview.fields.externalFiles,
	},
})

type Item = ManagedContentItem

const itemsOf = (
	queries: {
		readonly modpack: AsyncResult.AsyncResult<ReadonlyArray<Item>, unknown>
		readonly notInstalled: AsyncResult.AsyncResult<ReadonlyArray<Item>, unknown>
	},
	source: typeof Source.Type,
) => (source._tag === 'Modpack' ? queries.modpack : queries.notInstalled)

const entryAt = (items: AsyncResult.AsyncResult<ReadonlyArray<Item>, unknown>, path: string) =>
	(AsyncResult.isSuccess(items) ? items.value : [])
		.map(toManagedEntry)
		.find((entry) => entry.row.path === path)

type Pack = Extract<typeof Source.Type, { readonly _tag: 'Modpack' }>

/** What came of a change, whose failure names the file by `title`. */
const outcome = (where: Where, path: string, title: string, sides: boolean) =>
	Command.map((result: ContentMessage) =>
		result._tag === 'FailedChange' || result._tag === 'FailedSides'
			? Message.FailedChange({ path, sides, reason: result.reason })
			: result._tag === 'FileInUse'
				? Message.FailedChange({ path, sides, reason: heldFile(where, title) })
				: Message.Changed({ path }),
	)

const setSides = (
	pack: Pack,
	{ row: { path }, title }: ContentEntry,
	sides: ReadonlyArray<{ readonly side: ContentSide; readonly enabled: boolean }>,
) =>
	SetSides.make({ where: pack.where, instanceId: pack.instanceId, path, sides }).pipe(
		outcome(pack.where, path, title, true),
	)

const Model = Schema.Struct({
	search: Schema.String,
	type: Schema.NullOr(ContentType),
	sort: ContentSort,
	/** The picked filters of each tab. */
	filters: Schema.Record(Schema.String, ContentFilters),
	/** The files being changed. */
	busy: Schema.Array(Schema.String),
	asking: Schema.Struct({ open: Schema.Boolean, question: SideQuestion }),
	/** The file whose menu is open. */
	menu: Schema.NullOr(Schema.String),
	switching: Schema.NullOr(SwitchTarget),
	/** The files a new version is replacing. */
	installing: Schema.Array(Schema.String),
})

const fresh: typeof Model.Type = {
	search: '',
	type: null,
	sort: DEFAULT_SORT,
	filters: {},
	busy: [],
	asking: {
		open: false,
		question: { path: '', side: 'server', enabled: true, warning: 'incompatible', title: '' },
	},
	menu: null,
	switching: null,
	installing: [],
}

const changing = (path: string) => ({
	busy: (busy: ReadonlyArray<string>) => [...busy, path],
})

const ended = (path: string) => ({
	busy: (busy: ReadonlyArray<string>) => busy.filter((each) => each !== path),
})

/** The files a modpack or a share brings, by type. The parent sets `open` false on `Closed`. */
export const ManagedContentModal = Html.component({
	name: 'ManagedContentModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		source: Source,
		title: Schema.String,
		sourceName: Schema.String,
		sourceIconUrl: Schema.NullOr(Schema.String),
		/** Each file can be turned on or off for the server and for its players. */
		sides: Schema.optional(Schema.Boolean),
		/** Why nothing can change now. */
		refused: Schema.optional(Schema.String),
	}),
	model: Model,
	message: Message,
	events: ManagedContentModalEvents,
	reads: { intl: I18n },
	queries: {
		modpack: {
			query: LinkedModpackContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'Modpack'
					? { where: source.where, instanceId: source.instanceId }
					: undefined,
		},
		instance: {
			query: InstanceInfo,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'Modpack' && source.where._tag === 'Local'
					? { where: source.where, instanceId: source.instanceId }
					: undefined,
		},
		notInstalled: {
			query: NotInstalledContent,
			args: ({ props: { open, source } }) =>
				open && source._tag === 'NotInstalled'
					? { versionIds: source.versionIds, externalFiles: source.externalFiles }
					: undefined,
		},
	},
})
	.make({
		init: () => fresh,
		subscriptions: ({ props, queries }) => {
			const items = itemsOf(queries, props.source)
			return [
				props.open &&
					AsyncResult.isFailure(items) &&
					Subscription.make('failed-load', causeMessage(items.cause), (reason) =>
						Stream.succeed(Message.FailedLoad({ reason })),
					),
			]
		},
		update: {
			Searched: ($, { search }) => $.evolve({ search }),
			SelectedType: ($, { type }) => $.evolve({ type }),
			PickedSort: ($, { sort }) => $.evolve({ sort }),
			ChangedFilter: ($, { type, key, values }) =>
				$.evolve({
					filters: (filters) => {
						const { [key]: _, ...others } = filters[type] ?? {}
						return {
							...filters,
							[type]: values.length === 0 ? others : { ...others, [key]: values },
						}
					},
				}),
			Toggled: ($, { path, enabled }) => {
				const { source } = $.props
				const entry = entryAt(itemsOf($.queries, source), path)
				if (entry === undefined || source._tag !== 'Modpack' || $.model.busy.includes(path))
					return $.model
				// A server's file shows its switch at once, so nothing waits for the Core.
				const next = source.where._tag === 'Core' ? $ : $.evolve(changing(path))
				// Its file is on already, only no side has it.
				return entry.row.enabled && !isOn(entry)
					? next.run(
							setSides(
								source,
								entry,
								sidesToRestore(entry).map((side) => ({ side, enabled: true })),
							),
						)
					: next.run(
							ChangeContent.make({
								where: source.where,
								instanceId: source.instanceId,
								paths: [path],
								change: enabled ? 'enable' : 'disable',
							}).pipe(outcome(source.where, path, entry.title, false)),
						)
			},
			ClickedSide: ($, { path, side, enabled }) => {
				const { source } = $.props
				const entry = entryAt(itemsOf($.queries, source), path)
				if (entry === undefined || source._tag !== 'Modpack') return $.model
				const warning = readPreferences(source.instanceId).warnOnIncompatibleContent
					? sideWarning(entry, side, enabled)
					: null
				return warning === null
					? $.run(setSides(source, entry, [{ side, enabled }]))
					: $.evolve({
							asking: {
								open: true,
								question: { path, side, enabled, warning, title: entry.title },
							},
						})
			},
			ConfirmedSide: ($) => {
				const { source } = $.props
				const { path, side, enabled } = $.model.asking.question
				const entry = entryAt(itemsOf($.queries, source), path)
				const next = $.evolve({ asking: (asking) => ({ ...asking, open: false }) })
				return entry === undefined || source._tag !== 'Modpack'
					? next
					: next.run(setSides(source, entry, [{ side, enabled }]))
			},
			ClosedSide: ($) => $.evolve({ asking: (asking) => ({ ...asking, open: false }) }),
			Changed: ($, { path }) => $.evolve(ended(path)),
			FailedChange: ($, { path, sides, reason }) => {
				const name = entryAt(itemsOf($.queries, $.props.source), path)?.title ?? path
				return $.evolve(ended(path)).send(
					Notifications,
					failure(
						$.reads.intl.formatMessage(
							sides ? contentMessages.sidesFailed : contentMessages.toggleFailed,
							{ name },
						),
						reason,
					),
				)
			},
			FailedLoad: ($, { reason }) => {
				const { source } = $.props
				return $.set(fresh)
					.emit(ManagedContentModalEvents.Closed())
					.send(
						Notifications,
						failure(
							$.reads.intl.formatMessage(
								source._tag === 'Modpack' && source.where._tag === 'Core'
									? messages.failedOnServer
									: commonMessages.errorNotificationTitle,
							),
							reason,
						),
					)
			},
			ToggledMenu: ($, { path, open }) =>
				$.evolve({ menu: (menu) => (open ? path : menu === path ? null : menu) }),
			ClickedSwitch: ($, { target }) => $.evolve({ switching: target, menu: null }),
			ClosedSwitch: ($) => $.evolve({ switching: null }),
			StartedSwitch: ($, { paths }) =>
				$.evolve({ installing: (installing) => [...installing, ...paths] }),
			SettledSwitch: ($, { paths }) =>
				$.evolve({
					installing: (installing) => installing.filter((each) => !paths.includes(each)),
				}),
			ClickedFreeze: ($, { path, locked }) => {
				const { source } = $.props
				const entry = entryAt(itemsOf($.queries, source), path)
				return entry === undefined || source._tag !== 'Modpack'
					? $.model
					: $.evolve({ menu: null })
							.evolve(changing(path))
							.run(
								ChangeContent.make({
									where: source.where,
									instanceId: source.instanceId,
									paths: [path],
									change: locked ? 'freeze' : 'unfreeze',
								}).pipe(outcome(source.where, path, entry.title, false)),
							)
			},
			ClickedShowFile: ($, { path }) => {
				const { source } = $.props
				return source._tag === 'Modpack'
					? $.evolve({ menu: null }).run(
							ShowFile.make({ instanceId: source.instanceId, path }).pipe(
								Command.map((result) =>
									result._tag === 'FailedChange'
										? Message.FailedShow({ reason: result.reason })
										: Message.Ignored(),
								),
							),
						)
					: $.model
			},
			FailedShow: ($, { reason }) =>
				$.send(
					Notifications,
					failure($.reads.intl.formatMessage(commonMessages.errorNotificationTitle), reason),
				),
			ClickedCopyLink: ($, { url }) =>
				$.evolve({ menu: null }).run(
					CopyLink.make({ url }).pipe(Command.map(() => Message.Ignored())),
				),
			Ignored: ($) => $.model,
			Hid: ($) => $.set(fresh).emit(ManagedContentModalEvents.Closed()),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const t = intl.formatMessage
			const { source, sides = false, refused, ...props } = h.props
			const content = itemsOf(h.queries, source)
			const search =
				source._tag === 'NotInstalled'
					? {}
					: source.where._tag === 'Core'
						? { i: source.instanceId, core: source.where.coreId }
						: { i: source.instanceId }
			const all = AsyncResult.isSuccess(content) ? content.value.map(toManagedEntry) : []
			const types = ContentType.literals.filter((type) => all.some((entry) => entry.type === type))
			const type = types.find((each) => each === model.type) ?? types[0] ?? 'mod'
			const ofType = all.filter((entry) => entry.type === type)
			const options = filterOptions(ofType, { member: false, sides })
			const filters = offeredFilters(model.filters[type] ?? {}, options)
			const searched = searchEntries(sortEntries(all, model.sort), model.search)
			const shown = searched.filter((entry) => entry.type === type && passesFilters(entry, filters))
			const layout = sides
				? { ...SIDES_LAYOUT, columns: `${SIDES_LAYOUT.columns} !px-6` }
				: PLAIN_LAYOUT
			const width = sides ? '1080px' : '928px'
			const core = source._tag === 'Modpack' && source.where._tag === 'Core'
			const local = source._tag === 'Modpack' && source.where._tag === 'Local'
			const instance = AsyncResult.isSuccess(h.queries.instance) ? h.queries.instance.value : null
			const changes = changesOf(instance)
			const actionsOf = (entry: ContentEntry) => {
				const { path } = entry.row
				const { project, version } = entry
				const target =
					changes.toggles &&
					instance !== null &&
					!entry.row.locked &&
					project !== undefined &&
					version !== undefined
						? {
								path,
								projectId: project.id,
								versionId: version.id,
								title: entry.title,
								iconUrl: project.iconUrl ?? null,
								projectType: entry.type,
								gameVersion: instance.gameVersion,
								loader: instance.loader,
							}
						: undefined
				return [
					...(target === undefined
						? []
						: [
								{
									id: 'switch-version',
									label: t(commonMessages.switchVersionButton),
									icon: ArrowLeftRightIcon,
									onPick: Message.ClickedSwitch({ target }),
								},
							]),
					{
						id: 'show-file',
						label: t(commonMessages.showFileButton),
						icon: FolderOpenIcon,
						onPick: Message.ClickedShowFile({ path }),
					},
					...(project?.slug
						? [
								{
									id: 'copy-link',
									label: t(commonMessages.copyLinkButton),
									icon: ClipboardCopyIcon,
									onPick: Message.ClickedCopyLink({
										url: `https://modrinth.com/${entry.row.project_type}/${project.slug}`,
									}),
								},
							]
						: []),
					...(changes.freezes
						? [
								{
									id: entry.row.locked ? 'unfreeze-content' : 'freeze-content',
									label: t(entry.row.locked ? messages.unfreezeContent : messages.freezeContent),
									icon: entry.row.locked ? LockOpenIcon : LockIcon,
									onPick: Message.ClickedFreeze({ path, locked: !entry.row.locked }),
									divided: true,
								},
							]
						: []),
				]
			}
			// The widest row's lock, switch and menu, as Modrinth sizes the column.
			const actionsWidth = Math.max(
				56,
				...ofType.map((entry) =>
					[entry.row.locked && 36, changes.toggles && 48, 36]
						.filter((each) => each !== false)
						.reduce((sum, each) => sum + each + 8, -8),
				),
			)
			const columns = local
				? {
						gridTemplateColumns: `minmax(0,1.2fr) minmax(0,1fr) ${actionsWidth}px`,
					}
				: {}
			const column = (label: string) =>
				h.span.attr('role', 'columnheader').class('font-semibold text-secondary').children(label)

			const row = (entry: ContentEntry, index: number) => {
				const { path } = entry.row
				const { project, version } = entry
				const on = sidesOf(entry)
				const summary = {
					// A file of a modpack that Modrinth does not know came in its overrides.
					...summarize(entry, intl, local ? { provided: 'override' } : {}),
					installing: model.installing.includes(path),
					projectHref: project && AppRoute.Description.href({ params: { id: project.id }, search }),
					versionHref:
						project &&
						version &&
						AppRoute.Version.href({ params: { id: project.id, version: version.id }, search }),
				}
				const busy = model.busy.includes(path) || model.installing.includes(path)
				return h.div
					.key(path)
					.attr('role', 'row')
					.style(columns)
					.class(
						layout.columns,
						layout.row,
						'border-0 border-t border-solid border-surface-4',
						index % 2 === 1 ? 'bg-surface-1.5' : 'bg-surface-2',
						sides && refused !== undefined && 'opacity-50 grayscale',
					)
					.children(
						ContentSummary(h, { key: path, intl, content: summary }),
						sides &&
							h.div.class('min-w-0').children(
								on &&
									EnabledFor(h, {
										key: path,
										intl,
										sides: on,
										refused,
										onChange: (side, enabled) => Message.ClickedSide({ path, side, enabled }),
									}),
							),
						h.div.class('min-w-0', layout.wideOnly).children(ContentVersion(h, summary)),
						local &&
							h.div.class('flex shrink-0 items-center justify-end gap-2').children(
								entry.row.locked &&
									h.div.class('flex w-9 shrink-0 items-center justify-center').children(
										Tooltip(h, {
											key: `frozen:${path}`,
											text: t(messages.frozen),
											trigger: IconButton(h, {
												label: t(messages.frozen),
												type: 'quiet',
												disabled: true,
											}).children(LockIcon(h).class('size-5')),
										}),
									),
								changes.toggles &&
									HoverTip(h, {
										key: `toggle-tip:${path}`,
										text: refused ?? (busy ? t(messages.pleaseWait) : undefined),
										labelled: false,
										trigger: Toggle(h, {
											key: `toggle:${path}`,
											value: isOn(entry),
											disabled: refused !== undefined || busy,
											label: entry.title,
											onInput: (enabled) => Message.Toggled({ path, enabled }),
										}),
									}),
								ActionMenu(h, {
									key: `more:${path}`,
									label: t(commonMessages.moreOptionsButton),
									open: model.menu === path,
									onOpenChange: (open) => Message.ToggledMenu({ path, open }),
									options: actionsOf(entry),
									view: (menu) =>
										Tooltip(h, {
											key: `more-tip:${path}`,
											text: model.menu === path ? null : t(commonMessages.moreOptionsButton),
											trigger: menu
												.button(
													IconButton(h, {
														label: t(commonMessages.moreOptionsButton),
														type: 'quiet',
														disabled: refused !== undefined || busy,
													}),
													refused !== undefined || busy,
												)
												.children(MoreVerticalIcon(h).class('size-5')),
										}),
								}),
							),
						sides &&
							h.div.class('flex justify-end').children(
								HoverTip(h, {
									key: `toggle-tip:${path}`,
									text: refused,
									labelled: false,
									trigger: Toggle(h, {
										key: `toggle:${path}`,
										value: isOn(entry),
										disabled: refused !== undefined,
										label: entry.title,
										onInput: (enabled) => Message.Toggled({ path, enabled }),
									}),
								}),
							),
					)
			}

			const centered = h.div.class(
				'flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-secondary',
			)
			return NewModal(h, {
				props: { open: props.open, width, maxWidth: width, noPadding: true },
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					title: h.div.class('flex items-center gap-3').children(
						props.sourceIconUrl !== null &&
							Avatar(h, {
								key: 'source',
								props: {
									src: props.sourceIconUrl,
									alt: props.sourceName,
									size: '3rem',
									tintBy: props.sourceName,
								},
							}),
						h.span.class('text-2xl font-semibold text-contrast').children(props.title),
					),
					body: h.div.class('flex h-[min(600px,calc(100dvh-17rem))] flex-col').children(
						h.div
							.class(
								'flex shrink-0 flex-col gap-4 border-0 border-b border-solid border-surface-4 px-6 py-4',
							)
							.children(
								types.length > 1 &&
									TypeTabs(h, {
										key: 'types',
										intl,
										types,
										value: type,
										onSelect: (type) => Message.SelectedType({ type }),
										class: 'self-start !shadow-none',
									}),
								ListToolbar(h, {
									key: `toolbar:${type}`,
									intl,
									search: {
										value: model.search,
										onInput: (search) => Message.Searched({ search }),
										placeholder: t(messages.search, {
											count: ofType.filter((entry) => passesFilters(entry, filters)).length,
										}),
									},
									controls: [
										SortMenu(h, {
											key: 'sort',
											intl,
											fields: sortChoices(intl, sortFields(all)),
											value: model.sort,
											onSort: (sort) => Message.PickedSort({ sort }),
										}),
									],
									filters: {
										value: filters,
										onChange: (key, values) => Message.ChangedFilter({ type, key, values }),
										categories: filterCategories(intl, options),
										quickFilters: [
											{
												key: 'state',
												value: 'disabled',
												label: t(stateLabels.disabled),
												icon: HistoryIcon,
											},
										],
									},
								}),
							),
						!AsyncResult.isSuccess(content)
							? centered.key('loading').children(t(messages.loading))
							: all.length === 0
								? centered
										.key('empty')
										.children(
											h.span
												.class('text-xl font-semibold text-contrast')
												.children(t(messages.emptyTitle)),
											h.span.children(t(messages.emptyDescription)),
										)
								: shown.length === 0
									? centered.key('none').children(t(messages.noResults))
									: h.div
											.key('content')
											.attr('role', 'table')
											.class('@container min-h-0 flex-1 overflow-y-auto')
											.children(
												h.div
													.attr('role', 'row')
													.style(columns)
													.class(layout.columns, 'sticky top-0 z-10 h-12 bg-surface-3')
													.children(
														column(t(commonMessages.projectLabel)),
														sides && EnabledForHeader(h, intl),
														column(t(commonMessages.versionLabel)).class(layout.wideOnly),
														(sides || local) &&
															column(t(commonMessages.actionsLabel)).class('text-right'),
													),
												shown.map(row),
											),
						// Modrinth draws the footer even with nothing to count; a server's shows only with content.
						(all.length > 0 || !core) &&
							h.div
								.class(
									'flex shrink-0 items-center justify-between border-0 border-t border-solid border-surface-4 px-6 py-4',
								)
								.children(
									types
										.map((each) => ({
											type: each,
											count: searched.filter((entry) => entry.type === each).length,
										}))
										.filter(({ count }) => count > 0)
										.map(({ type, count }, index) =>
											h.div
												.key(type)
												.class('flex items-center gap-2')
												.children(
													index > 0 && BulletDivider(h),
													h.div
														.class('flex items-center gap-1.5 font-medium text-primary')
														.children(
															(core ? getProjectTypeIcon(type) : footerIcon(type))(h)
																.class('size-5 text-secondary')
																.attr('aria-hidden', 'true'),
															`${count} ${t(getProjectTypeTitleMessage(type), { count })}`,
														),
												),
										),
								),
						source._tag === 'Modpack' &&
							source.where._tag === 'Local' &&
							instance !== null &&
							SwitchVersionModal(h, {
								key: 'switch',
								props: {
									where: source.where,
									instanceId: source.instanceId,
									target: model.switching,
									locked: refused !== undefined,
									refused,
								},
								onEmit: {
									Closed: () => Message.ClosedSwitch(),
									PickedPack: () => Message.ClosedSwitch(),
									Installing: ({ paths }) => Message.StartedSwitch({ paths }),
									Settled: ({ paths }) => Message.SettledSwitch({ paths }),
								},
							}),
						ConfirmSide(h, {
							intl,
							open: model.asking.open,
							question: model.asking.question,
							disabled: refused !== undefined,
							onConfirm: Message.ConfirmedSide(),
							onClose: Message.ClosedSide(),
						}),
					),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				LinkedModpackContent.layer,
				InstanceInfo.layer,
				NotInstalledContent.layer,
				ShowFile.layer,
				ChangeContent.layer,
				SetSides.layer,
			),
		),
	)
