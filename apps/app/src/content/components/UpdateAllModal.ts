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
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { engines, onEngine } from '../engineCall.ts'
import { SwitchTarget } from './SwitchVersionModal.ts'

const messages = defineMessages({
	header: { id: 'update-all-modal.header', defaultMessage: 'Update projects' },
	project: { id: 'update-all-modal.project', defaultMessage: 'Project' },
	versions: { id: 'update-all-modal.versions', defaultMessage: 'Current version / New version' },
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
	Started: {},
	Failed: { reason: Schema.String },
	Hid: {},
})

const UpdateAllModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Starts one update of many files as a workflow, which the download manager follows and can cancel.
 * Cancelling it puts the content folders back.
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
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, updates }) =>
					onEngine(where, (engine) =>
						engine.BulkUpdateContentDiscard({ runId: uuidV4Unsafe(), instanceId, updates }),
					).pipe(
						Effect.matchCause({
							onSuccess: () => Message.Started(),
							onFailure: (cause) => Message.Failed({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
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

/** The versions `item` can update to, newest first: the newer ones that run here. */
const updatesFor = (
	{ target, updateTo }: UpdateItem,
	versions: ReadonlyArray<Version>,
): ReadonlyArray<Version> => {
	const current = versions.find(({ id }) => id === target.versionId)
	const recommended = versions.find(({ id }) => id === updateTo)
	const newer = versions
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
	return newer.length === 0 && recommended !== undefined ? [recommended] : newer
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

const COLUMNS = 'grid grid-cols-[304px_minmax(0,1fr)_128px]'
const CHECKBOX = '[&>span:first-child]:!size-6 [&>span:first-child]:!rounded-lg'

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
				const paths = $.props.items.map((item) => item.path)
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
			ClickedUpdate: ($) =>
				$.run(
					BulkUpdate.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						updates: $.props.items
							.filter(({ path }) => !$.model.unselected.includes(path))
							.map(({ path, updateTo }) => ({
								projectPath: path,
								versionId: $.model.picked[path] ?? updateTo,
							})),
					}),
				),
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
			Started: ($) => $.set(fresh).emit(UpdateAllModalEvents.Closed()),
			Failed: ($, { reason }) =>
				$.send(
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
				),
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
			const versions = [
				...versionsIn(lists),
				...recommended.flatMap(({ result }) =>
					AsyncResult.isSuccess(result) ? [result.value] : [],
				),
			]
			const rows = items.map((item) => {
				const choices = updatesFor(item, versions)
				const id = picked[item.path] ?? item.updateTo
				return { ...item, choices, version: choices.find((version) => version.id === id) }
			})
			const count = items.filter(({ path }) => !unselected.includes(path)).length
			const allSelected = items.length > 0 && count === items.length
			const running = h.isRunning(BulkUpdate)
			const viewed = rows.find(({ path }) => path === changelog.path)
			type Row = (typeof rows)[number]

			const picker = (key: string, { path, choices, version, target }: Row) =>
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
							disabled: running,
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
									.class('block min-w-0 truncate')
									.attr('title', version?.versionNumber)
									.children(version?.versionNumber ?? t(commonMessages.updateAvailableLabel)),
							)

			const header = h.div
				.key('header')
				.class(
					COLUMNS,
					'shrink-0 border-0 border-b border-solid border-surface-5 bg-surface-3 font-semibold',
				)
				.children(
					h.div.class('flex items-center gap-3 px-4 py-3').children(
						Checkbox(h, {
							key: 'all',
							class: CHECKBOX,
							value: allSelected,
							indeterminate: count > 0 && !allSelected,
							disabled: running,
							description: t(messages.selectAll),
							onInput: (selected) => Message.SelectedAll({ selected }),
						}),
						t(messages.project),
					),
					h.div.class('flex items-center px-4 py-3').children(t(messages.versions)),
					h.div
						.class('flex items-center justify-end px-4 py-3')
						.children(t(commonMessages.changelogLabel)),
				)

			const row = (item: Row, index: number) => {
				const { path, target, current } = item
				const viewLabel = t(messages.viewChangelog, { project: target.title })
				const covered = changelog.open ? '' : undefined
				return h.div
					.key(path)
					.class(
						COLUMNS,
						'h-[57px] items-center border-0 border-b border-solid border-surface-5',
						index % 2 ? 'bg-surface-1.5' : 'bg-surface-2',
						!running && 'cursor-pointer transition-[filter] hover:brightness-(--hover-brightness)',
					)
					.on('click', () => (running ? undefined : Message.OpenedChangelog({ path })))
					.children(
						h.div.class('flex min-w-0 items-center gap-3 px-4').children(
							Checkbox(h, {
								key: `select:${path}`,
								class: `shrink-0 ${CHECKBOX}`,
								value: !unselected.includes(path),
								disabled: running,
								description: t(messages.selectProject, { project: target.title }),
								onClick: ({ shift }) => Message.Selected({ path, shift }),
							}),
							h.div.class('flex min-w-0 items-center gap-2').children(
								Avatar(h, {
									key: `icon:${path}`,
									props: {
										src: target.iconUrl,
										alt: target.title,
										size: '28px',
										class: '!rounded-lg',
									},
								}),
								h.button
									.attrs({ type: 'button', 'aria-label': viewLabel, title: target.title })
									.disabled(running)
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
									.class('block w-[190px] min-w-0 shrink-0 truncate')
									.attr('title', current)
									.children(current),
								RightArrowIcon(h)
									.class('size-5 shrink-0 text-secondary')
									.attr('aria-hidden', 'true'),
								h.div.class('w-[220px] min-w-0 shrink-0').children(picker(`version:${path}`, item)),
							),
						h.div
							.attr('inert', covered)
							.class('flex justify-end px-4')
							.children(
								Tooltip(h, {
									key: `view:${path}`,
									text: viewLabel,
									trigger: Button(h, { size: 'sm', disabled: running })
										.class('!px-3')
										.attr('aria-label', viewLabel)
										.on('click', Message.OpenedChangelog({ path }))
										.children(PanelRightOpenIcon(h).attr('aria-hidden', 'true'), t(messages.view)),
								}),
							),
					)
			}

			const panel = h.section
				.key('changelog')
				.attr('aria-label', viewed && t(messages.changelogFor, { project: viewed.target.title }))
				.class(
					'absolute inset-y-0 right-0 z-10 flex w-[calc(100%-304px)] min-w-0 flex-col border-0 border-l border-solid border-surface-5 bg-surface-2 transition-[translate,opacity,visibility] duration-300 ease-in-out motion-reduce:transition-none',
					!changelog.open && 'invisible translate-x-full opacity-0',
				)
				.children(
					viewed !== undefined && [
						h.div
							.key('header')
							.class(
								'flex min-h-[68px] items-center gap-3 border-0 border-b border-solid border-surface-5 p-4',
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
								h.div.class('flex min-w-0 flex-1 items-center gap-2').children(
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
									.class('min-w-0', viewed.choices.length > 1 && 'w-[220px]')
									.children(picker('changelog-version', viewed)),
							),
						h.div
							.key(`changelog:${viewed.version?.id}`)
							.attrs({ role: 'region', tabindex: '0' })
							.class('min-h-0 flex-1 overflow-y-auto p-4 pb-14 [&_ul]:pl-5')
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
								'pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-surface-2 to-transparent',
							),
					],
				)

			return NewModal(h, {
				props: {
					open,
					header: t(messages.header),
					width: '1024px',
					maxWidth: '1024px',
					noPadding: true,
					focusHeader: true,
					disableClose: running,
					bodyClass: '!rounded-[20px] !bg-surface-3',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex min-h-0 flex-col').children(
						h.div
							.class(
								'relative flex max-h-[min(840px,calc(100dvh-17rem))] min-h-[min(550px,calc(100dvh-17rem))] min-w-0 flex-col overflow-clip bg-surface-3',
							)
							.children(
								loading || items.length === 0
									? h.div
											.key('status')
											.attr('role', 'status')
											.class('flex flex-1 items-center justify-center p-6 text-secondary')
											.children(t(loading ? messages.loading : messages.empty))
									: [
											header,
											h.div
												.key('rows')
												.class('min-h-0 flex-1 overflow-y-auto')
												.children(rows.map(row)),
											panel,
										],
							),
						h.div
							.class(
								'flex shrink-0 items-center justify-between gap-4 border-0 border-t border-solid border-surface-5 p-6',
							)
							.children(
								h.div
									.class('flex min-w-0 flex-1 items-start gap-2')
									.children(
										CircleAlertIcon(h).class('size-6 shrink-0 text-orange'),
										h.p
											.class('m-0 leading-6')
											.children(
												t(where._tag === 'Core' ? messages.serverWarning : messages.warning),
											),
									),
								h.div.class('flex shrink-0 gap-2').children(
									Button(h, { type: 'outlined', disabled: running })
										.on('click', Message.Hid())
										.children(XIcon(h), t(commonMessages.cancelButton)),
									Button(h, {
										type: 'colored',
										color: 'brand',
										disabled: loading || running || locked || count === 0,
									})
										.on('click', Message.ClickedUpdate())
										.children(
											DownloadIcon(h),
											h.span.class('tabular-nums').children(t(messages.update, { count })),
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
