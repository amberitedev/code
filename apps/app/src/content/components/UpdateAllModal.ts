import { Where } from '@amberite/client-runtime/instances'
import { GetProjectVersions, GetVersion } from '@amberite/client-runtime/queries/modrinth'
import type { Version } from '@amberite/contracts/modrinth'
import { renderHighlightedString } from '@amberite/shared/highlight'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { VersionChannelIndicator } from '@amberite/ui/components/base/VersionChannelIndicator'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { ProjectPageDescription } from '@amberite/ui/components/project/ProjectPageDescription'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { getModifiedSelection } from '@amberite/ui/utils/modified-selection'
import { versionMatchesCompatibilityTarget } from '@amberite/ui/utils/version-compatibility'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import PanelRightCloseIcon from '@modrinth/assets/icons/panel-right-close.svg?view'
import PanelRightOpenIcon from '@modrinth/assets/icons/panel-right-open.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ScrollArea } from 'effect/ui/kit'

import { causeMessage } from '../../causeMessage.ts'
import { outlivePage } from '../../outlivePage.ts'
import { engines, onEngine } from '../engineCall.ts'
import { SwitchTarget } from './SwitchVersionModal.ts'

const messages = defineMessages({
	header: { id: 'update-all-modal.header', defaultMessage: 'Update projects' },
	project: { id: 'update-all-modal.project', defaultMessage: 'Project' },
	projectList: { id: 'update-all-modal.project-list', defaultMessage: 'Project updates' },
	versions: { id: 'update-all-modal.versions', defaultMessage: 'Current version / New version' },
	currentVersion: { id: 'update-all-modal.current-version', defaultMessage: 'Current version' },
	newVersion: { id: 'update-all-modal.new-version', defaultMessage: 'New version' },
	selectAll: { id: 'update-all-modal.select-all', defaultMessage: 'Select all projects' },
	selectProject: {
		id: 'update-all-modal.select-project',
		defaultMessage: 'Select {project} for update',
	},
	warning: {
		id: 'update-all-modal.warning',
		defaultMessage:
			'We can’t guarantee updates are safe for your worlds. Review the changelogs and consider a backup.',
	},
	serverWarning: {
		id: 'update-all-modal.warning-server',
		defaultMessage:
			'We can’t guarantee updates will be safe for your server. Review the changelogs and consider a backup.',
	},
	update: {
		id: 'update-all-modal.update',
		defaultMessage: 'Update {count, plural, one {# project} other {# projects}}',
	},
	selectVersion: {
		id: 'update-all-modal.select-version',
		defaultMessage: 'New version for {project}',
	},
	viewChangelog: {
		id: 'update-all-modal.view-changelog',
		defaultMessage: 'View changelog for {project}',
	},
	view: { id: 'update-all-modal.view', defaultMessage: 'View' },
	changelogFor: {
		id: 'update-all-modal.changelog-for',
		defaultMessage: 'Changelog for {project}',
	},
	closeChangelog: { id: 'update-all-modal.close-changelog', defaultMessage: 'Close changelog' },
	noChangelog: {
		id: 'update-all-modal.no-changelog',
		defaultMessage: 'No changelog provided for this version.',
	},
	empty: { id: 'update-all-modal.empty', defaultMessage: 'No updates available.' },
	loading: { id: 'update-all-modal.loading', defaultMessage: 'Loading updates…' },
	results: {
		id: 'update-all-modal.results',
		defaultMessage:
			'{count, plural, one {# project ready to update} other {# projects ready to update}}',
	},
	noCompatibleUpdates: {
		id: 'update-all-modal.no-compatible-updates',
		defaultMessage: 'No compatible updates available.',
	},
	noVersion: { id: 'update-all-modal.no-version', defaultMessage: 'No compatible updates' },
	loadFailed: {
		id: 'content.page-layout.failed-to-load-updates',
		defaultMessage: 'Failed to load available updates',
	},
	failedOnServer: {
		id: 'hosting.content.failed-to-bulk-update',
		defaultMessage: 'Failed to update content',
	},
})

/** A file with an update, as the modal lists it. */
export const UpdateItem = Schema.Struct({
	path: Schema.String,
	/** The installed version's number. */
	current: Schema.String,
	/** The version the engine picked. */
	updateTo: Schema.String,
	target: SwitchTarget,
})
export type UpdateItem = typeof UpdateItem.Type

const Message = UiSchema.TaggedEnum({
	Selected: { path: Schema.String, shift: Schema.Boolean },
	SelectedAll: { selected: Schema.Boolean },
	PickedVersion: { path: Schema.String, versionId: Schema.String },
	OpenedChangelog: { path: Schema.String },
	ClosedChangelog: {},
	ClickedUpdate: {},
	FailedLoad: {},
	/** The update of `paths` ended, failed with `reason` or not. */
	Ended: { paths: Schema.Array(Schema.String), reason: Schema.NullOr(Schema.String) },
	Hid: {},
})

const UpdateAllModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/** On an instance the modal closes at the click, and the rows of `paths` show the install. */
	Installing: { paths: Schema.Array(Schema.String) },
	/** The update of `paths` ended, done or failed. */
	Settled: { paths: Schema.Array(Schema.String) },
})

/**
 * Updates many files as one workflow, which the download manager follows and can cancel.
 * Cancelling it puts the content folders back. A server's modal waits only for the start; an
 * instance's run is followed to its end, past the modal and the page.
 */
class BulkUpdate extends Command.Service<BulkUpdate>()('content/BulkUpdate', {
	args: {
		where: Where,
		instanceId: Schema.String,
		updates: Schema.Array(Schema.Struct({ projectPath: Schema.String, versionId: Schema.String })),
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(engines, (context) => ({ where, instanceId, updates }) => {
			const payload = { runId: uuidV4Unsafe(), instanceId, updates }
			const paths = updates.map(({ projectPath }) => projectPath)
			return onEngine(where, (engine) =>
				where._tag === 'Core'
					? Effect.asVoid(engine.BulkUpdateContentDiscard(payload))
					: engine.BulkUpdateContent(payload),
			).pipe(
				outlivePage,
				Effect.as(Message.Ended({ paths, reason: null })),
				// The download manager shows a run that failed.
				Effect.catchTags({
					InstallFailed: () => Effect.succeed(Message.Ended({ paths, reason: null })),
				}),
				Effect.catchCause((cause) =>
					Effect.succeed(Message.Ended({ paths, reason: causeMessage(cause) })),
				),
				Effect.provideContext(context),
			)
		}),
	)
}

/** Takes the focus while the changelog shows, and gives it back to the button that opened it. */
const FocusChangelog = Mount.make('FocusChangelog', {}, (heading: HTMLElement) =>
	Effect.suspend(() => {
		const before = document.activeElement
		heading.focus({ preventScroll: true })
		return Effect.never.pipe(
			Effect.ensuring(
				Effect.sync(() =>
					requestAnimationFrame(() => {
						if (before instanceof HTMLElement) before.focus({ preventScroll: true })
					}),
				),
			),
		)
	}),
)

type Lists = ReadonlyArray<{
	readonly result: AsyncResult.AsyncResult<ReadonlyArray<Version>, unknown>
}>

const versionsIn = (lists: Lists) =>
	lists.flatMap(({ result }) => (AsyncResult.isSuccess(result) ? result.value : []))

/** Every version loaded: the projects' lists and the engine's picks they lack. */
const loadedVersions = (
	lists: Lists,
	recommended: ReadonlyArray<{ readonly result: AsyncResult.AsyncResult<Version, unknown> }>,
) => [
	...versionsIn(lists),
	...recommended.flatMap(({ result }) => (AsyncResult.isSuccess(result) ? [result.value] : [])),
]

/** The versions `item` can update to, newest first: the engine's pick and the newer ones that run here. */
const updatesFor = (
	{ target, updateTo }: UpdateItem,
	versions: ReadonlyArray<Version>,
): ReadonlyArray<Version> => {
	const current = versions.find(({ id }) => id === target.versionId)
	return versions
		.filter(
			(version) =>
				version.projectId === target.projectId &&
				version.id !== target.versionId &&
				(version.id === updateTo ||
					((current === undefined ||
						version.datePublished.epochMilliseconds > current.datePublished.epochMilliseconds) &&
						versionMatchesCompatibilityTarget(
							{ game_versions: [...version.gameVersions], loaders: [...version.loaders] },
							target,
						))),
		)
		.toSorted((a, b) => b.datePublished.epochMilliseconds - a.datePublished.epochMilliseconds)
}

const Model = Schema.Struct({
	unselected: Schema.Array(Schema.String),
	/** Where a Shift-click's range starts. */
	anchor: Schema.UndefinedOr(Schema.String),
	/** The version picked for a path, in place of the engine's. */
	picked: Schema.Record(Schema.String, Schema.String),
	changelog: Schema.Struct({
		open: Schema.Boolean,
		/** Kept while the panel slides away. */
		path: Schema.NullOr(Schema.String),
	}),
})

const fresh: typeof Model.Type = {
	unselected: [],
	anchor: undefined,
	picked: {},
	changelog: { open: false, path: null },
}

const badge =
	(intl: VIntl, channel: string) =>
	<M>(h: Html.H<M>) =>
		VersionChannelIndicator(h, { intl, channel }).class(
			'!size-6 shrink-0 !text-sm !font-medium',
			channel === 'release'
				? '!bg-highlight-green !text-green'
				: channel === 'beta'
					? '!bg-highlight-orange !text-orange'
					: '!bg-highlight-red !text-red',
		)

const COLUMNS =
	'grid @[720px]:grid-cols-[240px_minmax(0,1fr)_120px] @[900px]:grid-cols-[240px_minmax(0,1fr)_128px] @[940px]:grid-cols-[304px_minmax(0,1fr)_128px] @[1080px]:grid-cols-[360px_minmax(0,1fr)_128px]'
const CHECKBOX = '[&>span:first-child]:!size-6 [&>span:first-child]:!rounded-lg'
const HOVER = 'cursor-pointer transition-[filter] hover:brightness-(--hover-brightness)'

/** The rows of `items` and where each stands, as the modal shows them. */
const rowsOf = (
	items: ReadonlyArray<UpdateItem>,
	versions: ReadonlyArray<Version>,
	picked: Readonly<Record<string, string>>,
) =>
	items.map((item) => {
		const choices = updatesFor(item, versions)
		const id = picked[item.path] ?? item.updateTo
		const version = choices.find((each) => each.id === id) ?? choices[0]
		return {
			...item,
			choices,
			version,
			/** Off with "No compatible updates" when only the installed version is left. */
			available: version !== undefined || item.updateTo !== item.target.versionId,
		}
	})

/**
 * Picks which files of `items` to update and to which version, each to the engine's pick unless
 * changed. The parent owns `open` and sets it false on `Closed`.
 */
export const UpdateAllModal = Html.component({
	name: 'UpdateAllModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		where: Where,
		instanceId: Schema.String,
		items: Schema.Array(UpdateItem),
		/** Nothing can change now. */
		locked: Schema.Boolean,
	}),
	model: Model,
	message: Message,
	events: UpdateAllModalEvents,
	reads: { intl: I18n },
	queries: {
		lists: {
			queryMany: GetProjectVersions,
			args: ({ props: { open, items } }) =>
				open ? [...new Set(items.map(({ target }) => target.projectId))].map((id) => ({ id })) : [],
		},
		recommended: {
			queryMany: GetVersion,
			args: ({ props: { open, items }, queries }) => {
				if (!open || queries.lists.some(({ result }) => AsyncResult.isInitial(result))) return []
				const listed = new Set(versionsIn(queries.lists).map(({ id }) => id))
				return items
					.filter(({ updateTo }) => !listed.has(updateTo))
					.map(({ updateTo }) => ({ id: updateTo }))
			},
		},
	},
})
	.make({
		init: () => fresh,
		subscriptions: ({ queries }) => [
			queries.lists.some(({ result }) => AsyncResult.isFailure(result)) &&
				Subscription.make('failed-load', null, () => Stream.succeed(Message.FailedLoad())),
		],
		update: {
			Selected: ($, { path, shift }) => {
				const versions = loadedVersions($.queries.lists, $.queries.recommended)
				const paths = rowsOf($.props.items, versions, $.model.picked)
					.filter(({ available }) => available)
					.map((row) => row.path)
				const next = getModifiedSelection(
					paths,
					new Set(paths.filter((each) => !$.model.unselected.includes(each))),
					path,
					$.model.anchor,
					{ shift, ctrl: !shift, meta: false },
				)
				return next === undefined
					? $.model
					: $.evolve({
							unselected: paths.filter((each) => !next.selectedIds.has(each)),
							anchor: next.anchorId,
						})
			},
			SelectedAll: ($, { selected }) =>
				$.evolve({
					unselected: selected ? [] : $.props.items.map(({ path }) => path),
					anchor: undefined,
				}),
			PickedVersion: ($, { path, versionId }) =>
				$.evolve({
					picked: (picked) => ({ ...picked, [path]: versionId }),
					unselected: (paths) => paths.filter((each) => each !== path),
				}),
			OpenedChangelog: ($, { path }) => $.evolve({ changelog: { open: true, path } }),
			ClosedChangelog: ($) =>
				$.evolve({ changelog: (changelog) => ({ ...changelog, open: false }) }),
			ClickedUpdate: ($) => {
				const { where, instanceId, items } = $.props
				const versions = loadedVersions($.queries.lists, $.queries.recommended)
				const updates = rowsOf(items, versions, $.model.picked)
					.filter(({ path, available }) => available && !$.model.unselected.includes(path))
					.map(({ path, version, updateTo }) => ({
						projectPath: path,
						versionId: version?.id ?? updateTo,
					}))
				if (updates.length === 0) return $.model
				const updating = BulkUpdate.make({ where, instanceId, updates })
				return where._tag === 'Core'
					? $.run(updating)
					: $.set(fresh)
							.emit(
								UpdateAllModalEvents.Installing({
									paths: updates.map(({ projectPath }) => projectPath),
								}),
								UpdateAllModalEvents.Closed(),
							)
							.run(updating)
			},
			FailedLoad: ($) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.loadFailed),
							text: '',
							type: 'error',
						},
					}),
				),
			Ended: ($, { paths, reason }) => {
				const told =
					reason === null
						? $
						: $.send(
								Notifications,
								NotificationChange.Added({
									notification: {
										title: $.reads.intl.formatMessage(
											$.props.where._tag === 'Core'
												? messages.failedOnServer
												: commonMessages.errorNotificationTitle,
										),
										text: reason,
										type: 'error',
									},
								}),
							)
				if ($.props.where._tag === 'Local')
					return told.emit(UpdateAllModalEvents.Settled({ paths }))
				return reason === null ? told.set(fresh).emit(UpdateAllModalEvents.Closed()) : told
			},
			Hid: ($) => $.set(fresh).emit(UpdateAllModalEvents.Closed()),
		},
		view: (h, { unselected, picked, changelog }) => {
			const intl = h.reads.intl
			const t = intl.formatMessage
			const { items, open, where, locked } = h.props
			const { lists, recommended } = h.queries
			const loading =
				lists.some(({ result }) => AsyncResult.isInitial(result)) ||
				recommended.some(({ result }) => AsyncResult.isInitial(result))
			const rows = rowsOf(items, loadedVersions(lists, recommended), picked)
			// Only a server's modal stays open while its update starts.
			const running = where._tag === 'Core' && h.isRunning(BulkUpdate)
			const off = loading || running
			const available = rows.filter((row) => row.available)
			const count = available.filter(({ path }) => !unselected.includes(path)).length
			const allSelected = available.length > 0 && count === available.length
			const viewed = rows.find(({ path }) => path === changelog.path)
			const status = loading
				? t(messages.loading)
				: rows.length === 0
					? t(messages.empty)
					: available.length === 0
						? t(messages.noCompatibleUpdates)
						: t(messages.results, { count: available.length })
			type Row = (typeof rows)[number]

			const picker = (key: string, { path, choices, version, target }: Row, wrap = false) =>
				version !== undefined && choices.length > 1
					? Combobox(h, {
							key,
							size: 'sm',
							class: 'w-full text-sm [&>button]:!gap-1.5 [&>button]:!rounded-xl [&>button]:!px-3',
							menuClass: 'min-w-[240px]',
							label: t(messages.selectVersion, { project: target.title }),
							options: choices.map(({ id, versionNumber, versionType }) => ({
								value: id,
								label: versionNumber,
								badge: badge(intl, versionType),
							})),
							value: version.id,
							prefix: badge(intl, version.versionType)(h),
							disabled: off,
							onSelect: (versionId) => Message.PickedVersion({ path, versionId }),
						})
					: h.div
							.key(key)
							.class(
								'flex min-h-8 min-w-0 items-center gap-1.5 pl-3 text-sm font-medium text-contrast',
							)
							.children(
								version !== undefined && badge(intl, version.versionType)(h),
								h.span
									.class('min-w-0', wrap ? 'break-all' : 'block truncate')
									.attr('title', wrap ? undefined : version?.versionNumber)
									.children(version?.versionNumber ?? t(commonMessages.updateAvailableLabel)),
							)

			const select = (key: string, row: Row) =>
				Checkbox(h, {
					key,
					class: `shrink-0 ${CHECKBOX}`,
					value: row.available && !unselected.includes(row.path),
					disabled: off || !row.available,
					description: t(messages.selectProject, { project: row.target.title }),
					onClick: ({ shift }) => Message.Selected({ path: row.path, shift }),
				})

			const icon = (key: string, { target }: Row) =>
				Avatar(h, {
					key,
					props: { src: target.iconUrl, alt: target.title, size: '28px', class: '!rounded-lg' },
				})

			const viewButton = (key: string, { path, target, available }: Row) => {
				const label = t(messages.viewChangelog, { project: target.title })
				return Tooltip(h, {
					key,
					text: label,
					trigger: Button(h, { size: 'sm', disabled: off || !available })
						.class('!px-3')
						.attr('aria-label', label)
						.on('click', Message.OpenedChangelog({ path }))
						.children(PanelRightOpenIcon(h).attr('aria-hidden', 'true'), t(messages.view)),
				})
			}

			// A row with no update keeps its clicks, so they don't close the changelog.
			const opens = ({ path, available }: Row) =>
				available && !off ? Message.OpenedChangelog({ path }) : undefined

			const header = h.div
				.key('header')
				.class(
					COLUMNS,
					'relative z-[1] shrink-0 border-0 border-b border-solid border-surface-5 bg-surface-3 font-semibold',
				)
				.children(
					h.div.class('flex items-center gap-3 px-4 py-3').children(
						Checkbox(h, {
							key: 'all',
							class: CHECKBOX,
							value: allSelected,
							indeterminate: count > 0 && !allSelected,
							disabled: off || available.length === 0,
							description: t(messages.selectAll),
							onInput: (selected) => Message.SelectedAll({ selected }),
						}),
						h.span.class('hidden @[720px]:inline').children(t(messages.project)),
						h.span.class('@[720px]:hidden').children(t(messages.selectAll)),
					),
					h.div.class('hidden items-center px-4 py-3 @[720px]:flex').children(t(messages.versions)),
					h.div
						.class('hidden items-center justify-end truncate px-4 py-3 text-right @[720px]:flex')
						.children(t(commonMessages.changelogLabel)),
					h.div.class(
						'pointer-events-none absolute inset-x-0 top-full h-6 bg-linear-to-b from-surface-2 to-transparent opacity-0 transition-opacity duration-150 group-data-[overflow-y-start]/rows:opacity-100',
					),
				)

			const tableRow = (row: Row, index: number) => {
				const { path, target, current, available } = row
				const covered = changelog.open ? '' : undefined
				return h.div
					.key(path)
					.class(
						COLUMNS,
						'h-[57px] items-center border-0 border-b border-solid border-surface-5',
						index % 2 ? 'bg-surface-1.5' : 'bg-surface-2',
						available && !off && HOVER,
					)
					.on('click', () => opens(row))
					.children(
						h.div.class('flex min-w-0 items-center gap-3 px-4').children(
							select(`select:${path}`, row),
							h.div.class('flex min-w-0 items-center gap-2').children(
								icon(`icon:${path}`, row),
								h.button
									.attrs({
										type: 'button',
										'aria-label': t(messages.viewChangelog, { project: target.title }),
										title: target.title,
									})
									.disabled(off || !available)
									.class(
										'min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium text-contrast hover:underline focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
									)
									.on('click', Message.OpenedChangelog({ path }))
									.children(target.title),
							),
						),
						h.div
							.attr('inert', covered)
							.class('flex min-w-0 items-center gap-2 px-4')
							.children(
								h.span
									.class(
										'block w-[120px] min-w-0 shrink-0 truncate @[800px]:w-[150px] @[900px]:w-[190px]',
									)
									.attr('title', current)
									.children(current),
								RightArrowIcon(h)
									.class('size-5 shrink-0 text-secondary')
									.attr('aria-hidden', 'true'),
								h.div
									.class('w-[152px] min-w-0 shrink-0 @[800px]:w-[180px] @[900px]:w-[220px]')
									.children(
										available
											? picker(`version:${path}`, row)
											: h.span
													.class('block truncate text-sm text-secondary')
													.children(t(messages.noVersion)),
									),
							),
						h.div
							.attr('inert', covered)
							.class('flex justify-end px-4')
							.children(viewButton(`view:${path}`, row)),
					)
			}

			const card = (row: Row) => {
				const { path, target, current, available } = row
				return h.div
					.key(path)
					.attrs({ role: 'group', 'aria-label': target.title })
					.class(
						'card-surface min-w-0 border-surface-5 bg-surface-2 p-4 shadow-none',
						available && !off && HOVER,
					)
					.on('click', () => opens(row))
					.children(
						h.div.class('flex min-w-0 items-center gap-3').children(
							select(`card-select:${path}`, row),
							icon(`card-icon:${path}`, row),
							h.button
								.attrs({
									type: 'button',
									'aria-label': t(messages.viewChangelog, { project: target.title }),
								})
								.disabled(off || !available)
								.class(
									'min-w-0 flex-1 cursor-pointer break-words border-0 bg-transparent p-0 text-left font-medium text-contrast hover:underline focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
								)
								.on('click', Message.OpenedChangelog({ path }))
								.children(target.title),
							viewButton(`card-view:${path}`, row),
						),
						h.div
							.class('mt-4 flex min-w-0 flex-col gap-3')
							.children(
								h.div
									.class('min-w-0')
									.children(
										h.div
											.class('text-sm font-semibold text-secondary')
											.children(t(messages.currentVersion)),
										h.div.class('mt-1 break-all text-sm').children(current),
									),
								h.div
									.class('min-w-0')
									.children(
										h.div
											.class('text-sm font-semibold text-secondary')
											.children(t(messages.newVersion)),
										available
											? h.div
													.class('mt-1 w-full')
													.children(picker(`card-version:${path}`, row, true))
											: h.div.class('mt-1 text-sm text-secondary').children(t(messages.noVersion)),
									),
							),
					)
			}

			const list = ScrollArea(h, {
				key: 'rows',
				view: (area) =>
					area
						.root(
							h.div.class(
								'group/rows min-h-0 w-full min-w-0 flex-col bg-surface-3',
								changelog.open ? 'hidden @[720px]:flex' : 'flex',
							),
						)
						.attr('aria-busy', loading ? 'true' : undefined)
						.children(
							!loading && rows.length > 0 && header,
							area
								.viewport(
									h.div
										.attrs({ role: 'region', 'aria-label': t(messages.projectList) })
										.class(
											'scroll-area-viewport min-h-0 flex-1 bg-surface-3 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-shadow',
										),
								)
								.on('click', () => (changelog.open ? Message.ClosedChangelog() : undefined))
								.children(
									area.content(h.div.class('h-full')).children(
										!loading && rows.length > 0
											? [
													h.div
														.key('table')
														.class('hidden @[720px]:block')
														.children(rows.map(tableRow)),
													h.div
														.key('cards')
														.class('flex flex-col gap-3 p-3 @[720px]:hidden')
														.children(rows.map(card)),
												]
											: h.div
													.key('status')
													.class('flex h-full items-center justify-center gap-2 p-6 text-secondary')
													.children(
														loading && SpinnerIcon(h).class('size-6').attr('aria-hidden', 'true'),
														t(loading ? messages.loading : messages.empty),
													),
									),
								),
							area.scrollbar({
								element: h.div.class('scroll-area-scrollbar z-[2]'),
								thumb: h.div.class('scroll-area-thumb'),
							}),
							h.div.class(
								'pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-surface-2 to-transparent opacity-0 transition-opacity duration-150 group-data-[overflow-y-end]/rows:opacity-100',
							),
						),
			})

			const panel = h.section
				.key('changelog')
				.attr('aria-label', viewed && t(messages.changelogFor, { project: viewed.target.title }))
				.class(
					'@container absolute inset-y-0 right-0 z-10 flex w-full min-w-0 flex-col border-0 border-l border-solid border-surface-5 bg-surface-2 transition-[translate,opacity,visibility] duration-300 ease-in-out @[720px]:w-[calc(100%-240px)] @[940px]:w-[calc(100%-304px)] @[1080px]:w-[calc(100%-360px)] @max-[720px]:transition-none motion-reduce:transition-none',
					!changelog.open && 'invisible translate-x-full opacity-0',
				)
				.children(
					viewed !== undefined && [
						h.div
							.key('header')
							.class(
								'grid min-h-[68px] grid-cols-[auto_minmax(0,1fr)] items-center gap-3 border-0 border-b border-solid border-surface-5 p-4 @[560px]:flex @[560px]:flex-wrap',
							)
							.children(
								Tooltip(h, {
									key: 'close',
									text: t(messages.closeChangelog),
									trigger: IconButton(h, {
										type: 'quiet',
										size: 'sm',
										label: t(messages.closeChangelog),
									})
										.on('click', Message.ClosedChangelog())
										.children(PanelRightCloseIcon(h).attr('aria-hidden', 'true')),
								}),
								h.div.class('flex min-w-0 items-center gap-2 @[560px]:flex-1').children(
									Avatar(h, {
										key: 'icon',
										props: {
											src: viewed.target.iconUrl,
											alt: viewed.target.title,
											size: '36px',
											class: '!rounded-lg',
										},
									}),
									(changelog.open
										? h.h3.key(viewed.path).onMount(FocusChangelog({}))
										: h.h3.key('closing')
									)
										.attrs({ tabindex: '-1', title: viewed.target.title })
										.class(
											'm-0 min-w-0 flex-1 truncate text-xl font-semibold text-contrast focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
										)
										.children(viewed.target.title),
								),
								h.div
									.class('col-span-2 flex min-w-0 items-center gap-2 @[560px]:col-span-1')
									.children(
										h.div
											.class(
												'min-w-0 flex-1 @[560px]:flex-none',
												viewed.choices.length > 1 && '@[560px]:w-[220px]',
											)
											.children(picker('changelog-version', viewed)),
									),
							),
						h.div
							.key(`changelog:${viewed.version?.id}`)
							.attrs({ role: 'region', tabindex: '0' })
							.class('relative min-h-0 flex-1 overflow-y-auto p-4 pb-14 [&_ul]:pl-5')
							.children(
								viewed.version?.changelog
									? ProjectPageDescription(h, {
											html: renderHighlightedString(viewed.version.changelog),
										})
									: h.p.class('m-0 text-secondary').children(t(messages.noChangelog)),
							),
						h.div
							.key('fade')
							.class(
								'pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-linear-to-t from-surface-2 to-transparent',
							),
					],
				)

			const updateLabel = (each: number) => t(messages.update, { count: each })

			return NewModal(h, {
				props: {
					open,
					header: t(messages.header),
					width: '1024px',
					maxWidth: '1024px',
					noPadding: true,
					focusHeader: true,
					disableClose: running,
					bodyClass: '@container !rounded-[20px] !bg-surface-3',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex min-h-0 flex-col').children(
						h.div.attr('role', 'status').class('sr-only').children(status),
						h.div
							.class(
								'relative flex max-h-[min(840px,calc(100dvh-17rem))] min-h-[min(550px,calc(100dvh-17rem))] min-w-0 shrink overflow-clip bg-surface-2',
							)
							.children(list, !loading && rows.length > 0 && panel),
						h.div
							.class(
								'flex shrink-0 flex-col items-stretch justify-between gap-4 border-0 border-t border-solid border-surface-5 p-4 @[720px]:flex-row @[720px]:items-center @[720px]:p-6',
							)
							.children(
								h.div
									.class('flex min-w-0 flex-1 items-start gap-2')
									.children(
										CircleAlertIcon(h)
											.class('size-6 shrink-0 text-orange')
											.attr('aria-hidden', 'true'),
										h.p
											.class('m-0 leading-6')
											.children(
												t(where._tag === 'Core' ? messages.serverWarning : messages.warning),
											),
									),
								h.div
									.class(
										'flex w-full min-w-0 flex-col gap-2 @[480px]:w-auto @[480px]:flex-row @[480px]:flex-wrap @[480px]:self-end @[720px]:ml-auto @[720px]:shrink-0',
									)
									.children(
										Button(h, { type: 'outlined', disabled: running })
											.class('w-full justify-center @[480px]:w-auto')
											.on('click', Message.Hid())
											.children(
												XIcon(h).attr('aria-hidden', 'true'),
												t(commonMessages.cancelButton),
											),
										Button(h, {
											type: 'colored',
											color: 'brand',
											disabled: loading || locked || count === 0,
											loading: running,
										})
											.class('w-full justify-center @[480px]:w-auto')
											.on('click', Message.ClickedUpdate())
											.children(
												DownloadIcon(h).attr('aria-hidden', 'true'),
												h.span.class('grid tabular-nums').children(
													[...new Set([0, 1, 2, rows.length])].map((each) =>
														h.span
															.key(`reserve:${each}`)
															.attr('aria-hidden', 'true')
															.class('invisible col-start-1 row-start-1 whitespace-nowrap')
															.children(updateLabel(each)),
													),
													h.span
														.key('label')
														.class('col-start-1 row-start-1 justify-self-center')
														.children(updateLabel(count)),
												),
											),
									),
							),
					),
				},
			})
		},
	})
	.pipe(
		Component.provide(Layer.mergeAll(BulkUpdate.layer, GetProjectVersions.layer, GetVersion.layer)),
	)
