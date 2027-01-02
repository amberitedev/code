import './DownloadManager.css'

import { Where } from '@amberite/client-runtime/instances'
import { InstanceInfo } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { LoadingBars } from '@amberite/client-runtime/queries/playing/LoadingBars'
import { WorkflowName } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { useFormatNumber } from '@amberite/ui/composables/format-number'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Arr from 'effect/Array'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { engines, onEngine } from '../content/engineCall.ts'
import { AppRoute } from '../routes.ts'
import {
	ClearedUploads,
	DismissedUpload,
	Pushes,
	type Upload,
	uploadedFraction,
} from '../sharing/pushes.ts'
import {
	canCancel,
	CanceledDebugExport,
	ClearedSavedDebugExports,
	type DebugExport,
	DebugExports,
	DismissedDebugExport,
	RevealedDebugExport,
} from '../troubleshooting/debug-exports.ts'
import { InspectDetails } from '../troubleshooting/inspect-details.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'
import {
	ANNOUNCED_MS,
	Announcement,
	announcementOf,
	see,
	Seen,
	type Section,
	type TaskList,
} from './announce.ts'
import {
	detailsOf,
	etaLabel,
	kindOf,
	progressLabelOf,
	rateLabel,
	textOf,
	titleOf,
} from './run-text.ts'
import { RecentTask, type Task as ShownTask, TaskCard } from './TaskCard.ts'
import { TasksButton } from './TasksButton.ts'
import { fractionOf, type TrackedRun, TrackedRuns } from './tracked-runs.ts'

const messages = defineMessages({
	tasks: { id: 'app.download-manager.tasks', defaultMessage: 'Tasks' },
	active: { id: 'app.download-manager.active-count', defaultMessage: '{count} active' },
	recent: { id: 'app.download-manager.recent', defaultMessage: 'Recent' },
	clearCompleted: {
		id: 'app.download-manager.clear-completed',
		defaultMessage: 'Clear all completed tasks',
	},
	cancel: { id: 'app.download-manager.cancel', defaultMessage: 'Cancel installation' },
	dismiss: { id: 'app.action-bar.install.dismiss', defaultMessage: 'Dismiss' },
	remove: { id: 'app.download-manager.remove', defaultMessage: 'Remove from history' },
})

const exportStages = defineMessages({
	preparing: { id: 'app.debug-export.preparing', defaultMessage: 'Preparing files…' },
	exporting: { id: 'app.debug-export.exporting', defaultMessage: 'Exporting…' },
	finishing: { id: 'app.debug-export.finishing', defaultMessage: 'Finishing…' },
})

const publishStages = defineMessages({
	preparing: { id: 'app.shared-instance-publish.preparing', defaultMessage: 'Preparing update…' },
	uploading: { id: 'app.shared-instance-publish.uploading', defaultMessage: 'Pushing update…' },
	pushed: { id: 'app.shared-instance-publish.pushed', defaultMessage: 'Update pushed' },
})

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	Hovered: { hovered: Schema.Boolean },
	MeasuredSummary: { width: Schema.Number },
	/** A task came, moved on or went. */
	ChangedTasks: {},
	EndedAnnouncement: {},
	ChangedRate: { rate: Schema.Number },
	SettledRate: { known: Schema.Boolean },
	ClickedCancel: { where: Where, executionId: Schema.String },
	ClickedRetry: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	/** Undoes a failed run, whose row then goes. */
	ClickedDismiss: { where: Where, executionId: Schema.String },
	RemovedRun: { executionId: Schema.String },
	ClickedDetails: { id: Schema.String, details: Schema.String },
	CanceledExport: { id: Schema.String },
	DismissedExport: { id: Schema.String },
	RevealedExport: { id: Schema.String },
	DismissedPush: { id: Schema.String },
	ClearedCompleted: {},
	/** The engine took a cancel, and the run leaves its list once it is undone. */
	Canceled: { id: Schema.String },
	Retried: { id: Schema.String },
	CopiedDetails: { id: Schema.String },
	ForgotCopy: { id: Schema.String },
	Failed: { id: Schema.String, reason: Schema.String },
})

/** Stops a run, even mid-download, and undoes what it did. */
export class CancelRun extends Command.Service<CancelRun>()('downloads/CancelRun', {
	args: { where: Where, executionId: Schema.String },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, executionId }) =>
					onEngine(where, (engine) => engine.CancelWorkflow({ executionId })).pipe(
						Effect.mapError(({ message }) => message),
						Effect.provideContext(context),
					),
		),
	)
}

/** Runs a failed run's failed step again. */
class RetryRun extends Command.Service<RetryRun>()('downloads/RetryRun', {
	args: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, executionId, workflow }) =>
					onEngine(where, (engine) => engine[`${workflow}Resume`]({ executionId })).pipe(
						Effect.mapError(({ message }) => message),
						Effect.provideContext(context),
					),
		),
	)
}

type Task = ShownTask<typeof Message.Type>

/**
 * The title bar's Tasks: every install, on this machine and on the account's Cores, the debug info
 * exports and the pushes. It is gone while there are none.
 */
export const DownloadManagerNoDeps = Html.component({
	name: 'DownloadManager',
	model: Schema.Struct({
		open: Schema.Boolean,
		hovered: Schema.Boolean,
		/** How wide the button's title and rate are, which it opens up to. */
		summaryWidth: Schema.Number,
		seen: Seen,
		announced: Schema.NullOr(Announcement),
		/** The last rate that was known, and whether one is for long enough to show it. */
		rate: Schema.Struct({ last: Schema.Number, known: Schema.Boolean }),
		/** The runs a cancel is out for. */
		canceling: Schema.Array(Schema.String),
		/** The tasks a retry or a copy is out for. */
		busy: Schema.Array(Schema.String),
		copied: Schema.Array(Schema.String),
		/** The runs taken off the list, unless they fail again. */
		dismissed: Schema.Array(Schema.String),
	}),
	message: Message,
	reads: {
		intl: I18n,
		exports: { provider: DebugExports, onChange: () => Message.ChangedTasks() },
		pushes: { provider: Pushes, onChange: () => Message.ChangedTasks() },
	},
	queries: {
		settings: { query: WatchClientSettings, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		runs: {
			queryMany: TrackedRuns,
			args: ({ queries }) => [
				{ where: { _tag: 'Local' as const } },
				...(AsyncResult.isSuccess(queries.cores) ? (queries.cores.value ?? []) : []).map(
					(core) => ({
						where: { _tag: 'Core' as const, coreId: core.id, name: core.name },
					}),
				),
			],
		},
		instances: {
			queryMany: InstanceInfo,
			args: ({ queries, reads }) =>
				Arr.dedupeWith(
					[
						...located(queries.runs).flatMap(({ where, tracked: { run, finishedAt } }) =>
							(run.title === '' || finishedAt !== null) && run.instanceId !== null
								? [{ where, instanceId: run.instanceId }]
								: [],
						),
						...reads.pushes.uploads.map(({ instanceId }) => ({
							where: { _tag: 'Local' as const },
							instanceId,
						})),
					],
					(a, b) => a.instanceId === b.instanceId,
				),
		},
		bars: {
			query: LoadingBars,
			args: ({ reads }) =>
				reads.pushes.uploads.some(({ ended }) => ended === null) ? {} : undefined,
		},
	},
}).make({
	init: () => ({
		open: false,
		hovered: false,
		summaryWidth: 0,
		seen: { lists: [], sections: {} },
		announced: null,
		rate: { last: 0, known: false },
		canceling: [],
		busy: [],
		copied: [],
		dismissed: [],
	}),
	subscriptions: ({ model, queries }) => {
		const rate = located(queries.runs).reduce(
			(sum, { tracked }) => sum + (rateOf(model, tracked) ?? 0),
			0,
		)
		return [
			...model.copied.map((id) =>
				Subscription.make('copied', id, (id) =>
					Stream.fromEffect(Effect.as(Effect.sleep('1500 millis'), Message.ForgotCopy({ id }))),
				),
			),
			Subscription.make(
				'runs',
				listsOf(model, queries.runs, [], []).flatMap(({ list, tasks }) => [
					list,
					...tasks.flatMap(({ id, section }) => [id, section]),
				]),
				() => Stream.make(Message.ChangedTasks()),
			),
			model.announced !== null &&
				Subscription.make('announced', [model.announced.kind, model.announced.id], ([kind]) =>
					Stream.fromEffect(
						Effect.as(Effect.sleep(ANNOUNCED_MS[kind]), Message.EndedAnnouncement()),
					),
				),
			rate > 0 &&
				Subscription.make('rate', rate, (rate) => Stream.make(Message.ChangedRate({ rate }))),
			// A download has no rate between two files, and the button must not jump each time.
			Subscription.make('rateKnown', rate > 0, (known) =>
				Stream.fromEffect(Effect.as(Effect.sleep('500 millis'), Message.SettledRate({ known }))),
			),
		]
	},
	update: {
		RequestedOpen: ($) => $.evolve({ open: true }),
		RequestedClose: ($) => $.evolve({ open: false }),
		Hovered: ($, { hovered }) => $.evolve({ hovered }),
		MeasuredSummary: ($, { width }) => $.evolve({ summaryWidth: width }),
		ChangedTasks: ($) => {
			const lists = listsOf(
				$.model,
				$.queries.runs,
				$.reads.exports.exports,
				$.reads.pushes.uploads,
			)
			const some = lists.some(({ tasks }) => tasks.length > 0)
			return $.evolve({
				seen: see($.model.seen, lists),
				announced: announcementOf($.model.seen, lists) ?? $.model.announced,
				// The button goes with its last task, and comes back as new.
				open: $.model.open && some,
				hovered: $.model.hovered && some,
				summaryWidth: some ? $.model.summaryWidth : 0,
			})
		},
		EndedAnnouncement: ($) => $.evolve({ announced: null }),
		ChangedRate: ($, { rate }) => $.evolve({ rate: { ...$.model.rate, last: rate } }),
		SettledRate: ($, { known }) => $.evolve({ rate: { ...$.model.rate, known } }),
		ClickedCancel: ($, args) =>
			$.evolve({
				canceling: [...$.model.canceling, args.executionId],
				announced: null,
			}).run(cancel(args)),
		ClickedDismiss: ($, args) =>
			$.evolve({
				canceling: [...$.model.canceling, args.executionId],
				dismissed: [...$.model.dismissed, args.executionId],
				announced: null,
				busy: [...$.model.busy, args.executionId],
			}).run(cancel(args)),
		RemovedRun: ($, { executionId }) =>
			$.evolve({ dismissed: [...$.model.dismissed, executionId] }),
		ClickedRetry: ($, args) =>
			$.evolve({
				busy: [...$.model.busy, args.executionId],
				canceling: without($.model.canceling, args.executionId),
				dismissed: without($.model.dismissed, args.executionId),
			}).run(
				RetryRun.make(args).pipe(
					Command.match({
						onSuccess: () => Message.Retried({ id: args.executionId }),
						onFailure: (reason) => Message.Failed({ id: args.executionId, reason }),
					}),
				),
			),
		ClickedDetails: ($, { id, details }) =>
			$.evolve({ busy: [...$.model.busy, id] }).run(
				InspectDetails.make({ details }).pipe(
					Command.match({
						onSuccess: () => Message.CopiedDetails({ id }),
						onFailure: (reason) => Message.Failed({ id, reason }),
					}),
				),
			),
		CanceledExport: ($, { id }) => $.send(DebugExports, CanceledDebugExport({ id })),
		DismissedExport: ($, { id }) => $.send(DebugExports, DismissedDebugExport({ id })),
		RevealedExport: ($, { id }) => $.send(DebugExports, RevealedDebugExport({ id })),
		DismissedPush: ($, { id }) => $.send(Pushes, DismissedUpload({ id })),
		ClearedCompleted: ($) =>
			$.evolve({
				dismissed: [
					...$.model.dismissed,
					...located($.queries.runs).flatMap(({ tracked: { run, finishedAt } }) =>
						finishedAt === null ? [] : [run.executionId],
					),
				],
			})
				.send(DebugExports, ClearedSavedDebugExports())
				.send(Pushes, ClearedUploads()),
		Canceled: ($, { id }) => $.evolve({ busy: without($.model.busy, id) }),
		Retried: ($, { id }) => $.evolve({ busy: without($.model.busy, id) }),
		CopiedDetails: ($, { id }) =>
			$.evolve({
				busy: without($.model.busy, id),
				copied: [...without($.model.copied, id), id],
			}),
		ForgotCopy: ($, { id }) => $.evolve({ copied: without($.model.copied, id) }),
		Failed: ($, { id, reason }) =>
			$.evolve({
				busy: without($.model.busy, id),
				canceling: without($.model.canceling, id),
				dismissed: without($.model.dismissed, id),
			}).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const instances = new Map(
			h.queries.instances.flatMap(({ args, result }) =>
				AsyncResult.isSuccess(result) ? [[args.instanceId, result.value] as const] : [],
			),
		)
		const alwaysDetails =
			AsyncResult.isSuccess(h.queries.settings) && h.queries.settings.value.alwaysShowCopyDetails
		const state = (id: string) => ({
			busy: model.busy.includes(id),
			copied: model.copied.includes(id),
		})
		const shownRuns = located(h.queries.runs)
			.filter(({ tracked }) => isShown(model, tracked))
			.map((each) => {
				const { run } = each.tracked
				const instance = run.instanceId === null ? undefined : instances.get(run.instanceId)
				return { ...each, instance, name: titleOf(intl, run, instance?.name) }
			})
		const tasks = [
			...shownRuns.map(({ where, tracked, instance, name }): Task => {
				const { run, items, startedAt, finishedAt } = tracked
				const done = finishedAt !== null
				const title =
					where._tag === 'Core' &&
					shownRuns.some((other) => other.name === name && other.where !== where)
						? `${name} (${where.name})`
						: name
				const failed = run.status._tag === 'Failed'
				const canceling = isCanceling(model, run)
				const details = failed || alwaysDetails ? detailsOf(run, title) : null
				const icon = run.icon ?? instance?.iconPath ?? null
				const bulk = run.workflow === 'BulkUpdateContent'
				const args = { where, executionId: run.executionId }
				return {
					...state(run.executionId),
					id: run.executionId,
					section: runSection(tracked),
					title,
					text: textOf(intl, tracked, canceling),
					kind: bulk && items !== null ? kindOf(intl, tracked) : null,
					icon:
						icon === null ? null : { instanceId: run.instanceId ?? run.executionId, path: icon },
					placeholder: BoxIcon,
					progress: fractionOf(run) ?? 0,
					overall: tracked.overall,
					progressLabel: [progressLabelOf(intl, run), bulk && rateLabel(intl, tracked.rate)]
						.filter(Boolean)
						.join(' · '),
					rate: rateOf(model, tracked),
					eta: canceling ? '' : etaLabel(intl, tracked.eta),
					canceling: canceling && !done,
					// A copy or an import also copies its files in this phase, and counts them.
					queued: run.phase === 'preparing_instance' && fractionOf(run) === null,
					startedAt,
					finishedAt,
					href:
						done && !canceling && where._tag === 'Local' && instance !== undefined
							? AppRoute.InstanceContent.href({ params: { id: instance.id } })
							: null,
					leave: done
						? {
								label: intl.formatMessage(messages.remove),
								message: Message.RemovedRun({ executionId: run.executionId }),
								disabled: false,
							}
						: failed
							? {
									label: intl.formatMessage(messages.dismiss),
									message: Message.ClickedDismiss(args),
									disabled: false,
								}
							: {
									label: intl.formatMessage(messages.cancel),
									message: Message.ClickedCancel(args),
									disabled: canceling,
								},
					retry: failed ? Message.ClickedRetry({ ...args, workflow: run.workflow }) : null,
					reveal: null,
					details:
						details === null ? null : Message.ClickedDetails({ id: run.executionId, details }),
				}
			}),
			...h.reads.exports.exports.map((each) => ({
				...state(each.id),
				...exportTask(intl, each),
			})),
			...h.reads.pushes.uploads.map((each) => ({
				...state(each.id),
				...pushTask(intl, each, {
					iconPath: instances.get(each.instanceId)?.iconPath ?? null,
					sent: uploadedFraction(h.queries.bars, each.instanceId),
					alwaysDetails,
				}),
			})),
		]
		const sectionOf = (section: Task['section']) => tasks.filter((task) => task.section === section)
		const active = sectionOf('active').sort((a, b) => a.startedAt - b.startedAt)
		const attention = sectionOf('attention').sort((a, b) => b.startedAt - a.startedAt)
		const complete = sectionOf('complete').sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
		const rate = rateLabel(
			intl,
			active.reduce((total, task) => total + (task.rate ?? 0), 0),
		)
		const announced = tasks.find(({ id }) => id === model.announced?.id)
		const shown = announced ?? active[0] ?? attention[0]
		const manager = () =>
			Popover(h, {
				key: 'tasks',
				props: {
					open: model.open,
					side: 'bottom',
					align: 'end',
					sideOffset: 8,
					collisionPadding: 8,
					arrowPadding: 12,
				},
				onEmit: {
					RequestedOpen: () => Message.RequestedOpen(),
					RequestedClose: () => Message.RequestedClose(),
					Settled: () => undefined,
				},
				view: (popover) =>
					h.span.class('contents').children(
						TasksButton(h, intl, {
							trigger: (button) => popover.trigger({ element: button }),
							open: model.open,
							hovered: model.hovered,
							shown: shown && { title: shown.title, failed: shown.section === 'attention' },
							announced: announced !== undefined,
							finished: announced !== undefined && model.announced?.kind === 'finished',
							activeCount: active.length,
							progress:
								active.length === 0
									? 0
									: active.reduce((sum, { overall }) => sum + overall, 0) / active.length,
							held: active.every(({ canceling, queued }) => canceling || queued),
							attention: attention.length > 0,
							rate: model.rate.known ? rateLabel(intl, model.rate.last) : '',
							summaryWidth: model.summaryWidth,
							onHover: (hovered) => Message.Hovered({ hovered }),
							onMeasure: (width) => Message.MeasuredSummary({ width }),
						}),
						popover.portal(h.div)?.children(
							popover
								.positioner(h.div.key('positioner').class('v-popper--theme-dropdown'))
								.children(
									popover
										.initialFocus(
											popover.popup(h.div.class('floating-menu tasks-panel relative outline-none')),
										)
										.attr('aria-label', intl.formatMessage(messages.tasks))
										.children(
											Panel(h, intl, { active, attention, complete, rate }),
											popover.arrow(
												h.div.class(
													'tooltip-arrow pointer-events-none z-10 size-2 border-0 border-b border-r border-solid border-surface-5 bg-surface-3',
												),
											),
										),
								),
						),
					),
			})
		return h.div.class('contents').children(tasks.length > 0 && manager())
	},
})

export const DownloadManager = DownloadManagerNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchClientSettings.layer,
			AccountCores.layer,
			TrackedRuns.layer,
			InstanceInfo.layer,
			LoadingBars.layer,
			CancelRun.layer,
			RetryRun.layer,
			InspectDetails.layer,
		),
	),
)

type H = Html.H<typeof Message.Type>

const cancel = (args: { readonly where: Where; readonly executionId: string }) =>
	CancelRun.make(args).pipe(
		Command.match({
			onSuccess: () => Message.Canceled({ id: args.executionId }),
			onFailure: (reason) => Message.Failed({ id: args.executionId, reason }),
		}),
	)

const without = <A>(all: ReadonlyArray<A>, one: A) => all.filter((each) => each !== one)

/** Every run each engine answered with, with the engine it runs on. */
const located = (
	runs: ReadonlyArray<{
		readonly args: { readonly where: Where }
		readonly result: AsyncResult.AsyncResult<ReadonlyArray<TrackedRun>, unknown>
	}>,
) =>
	runs.flatMap(({ args: { where }, result }) =>
		AsyncResult.isSuccess(result) ? result.value.map((tracked) => ({ where, tracked })) : [],
	)

type Runs = Parameters<typeof located>[0]

/** Where each task stands, for the button to announce what changes. */
const listsOf = (
	model: { readonly canceling: ReadonlyArray<string>; readonly dismissed: ReadonlyArray<string> },
	runs: Runs,
	exports: ReadonlyArray<DebugExport>,
	uploads: ReadonlyArray<Upload>,
): ReadonlyArray<TaskList> => [
	{
		list: 'app',
		tasks: [
			...exports.map(({ id, state }) => ({ id, section: exportSection(state), canceling: false })),
			...uploads.map(({ id, ended }) => ({ id, section: uploadSection(ended), canceling: false })),
		],
	},
	...runs.flatMap(({ args: { where }, result }) =>
		AsyncResult.isSuccess(result)
			? [
					{
						list: where._tag === 'Core' ? where.coreId : 'local',
						tasks: result.value
							.filter((tracked) => isShown(model, tracked))
							.map((tracked) => ({
								id: tracked.run.executionId,
								section: runSection(tracked),
								canceling: isCanceling(model, tracked.run),
							})),
					},
				]
			: [],
	),
]

const isShown = (
	{ dismissed }: { readonly dismissed: ReadonlyArray<string> },
	{ run, finishedAt }: TrackedRun,
) => finishedAt === null || !dismissed.includes(run.executionId)

/** A cancel whose cleanup failed comes back as failed, and can be asked for again. */
const isCanceling = (
	{ canceling }: { readonly canceling: ReadonlyArray<string> },
	run: TrackedRun['run'],
) => run.status._tag !== 'Failed' && canceling.includes(run.executionId)

const rateOf = (model: { readonly canceling: ReadonlyArray<string> }, { run, rate }: TrackedRun) =>
	isCanceling(model, run) ? null : rate

const runSection = ({ run, finishedAt }: TrackedRun): typeof Section.Type =>
	finishedAt !== null ? 'complete' : run.status._tag === 'Failed' ? 'attention' : 'active'

const exportSection = ({ _tag }: DebugExport['state']): typeof Section.Type =>
	_tag === 'Running' ? 'active' : _tag === 'Failed' ? 'attention' : 'complete'

const uploadSection = (ended: Upload['ended']): typeof Section.Type =>
	ended === null ? 'active' : ended.error === null ? 'complete' : 'attention'

const exportTask = (intl: VIntl, task: DebugExport): Omit<Task, 'busy' | 'copied'> => {
	const { id, path, instance, state } = task
	const t = intl.formatMessage
	const progress = state._tag === 'Running' ? state.progress : null
	const total = progress?.total ?? null
	const fraction =
		progress === null || total === null || total === 0
			? null
			: Math.min(progress.done / total, 0.99)
	const bytes = useFormatBytes(intl)
	return {
		id,
		section: exportSection(state),
		title: instance?.name ?? t(troubleshootingMessages.exportDebugInfo),
		text:
			state._tag === 'Failed'
				? state.error
				: state._tag === 'Succeeded'
					? t(commonMessages.savedLabel)
					: t(exportStages[progress?.stage ?? 'preparing']),
		kind: path.split(/[/\\]/).pop() ?? path,
		icon:
			instance === null || instance.iconPath === null
				? null
				: { instanceId: instance.id, path: instance.iconPath },
		placeholder: DownloadIcon,
		progress: fraction ?? 0,
		overall: fraction ?? 0,
		progressLabel:
			progress === null || total === null ? '' : `${bytes(progress.done)} / ${bytes(total)}`,
		rate: null,
		eta: '',
		// Nothing says when an export or a push began, so they come after the installs.
		startedAt: Number.MAX_SAFE_INTEGER,
		finishedAt: state._tag === 'Succeeded' ? state.finishedAt : null,
		canceling: false,
		queued: false,
		href: null,
		leave:
			state._tag === 'Running'
				? canCancel(task)
					? {
							label: t(commonMessages.cancelButton),
							message: Message.CanceledExport({ id }),
							disabled: false,
						}
					: null
				: {
						label: t(state._tag === 'Failed' ? messages.dismiss : messages.remove),
						message: Message.DismissedExport({ id }),
						disabled: false,
					},
		retry: null,
		reveal: state._tag === 'Succeeded' ? Message.RevealedExport({ id }) : null,
		details: state._tag === 'Failed' ? Message.ClickedDetails({ id, details: state.error }) : null,
	}
}

const pushTask = (
	intl: VIntl,
	{ id, instanceId, instanceName, ended }: Upload,
	{
		iconPath,
		sent,
		alwaysDetails,
	}: {
		readonly iconPath: string | null
		/** How much is uploaded; null while it prepares. */
		readonly sent: number | null
		readonly alwaysDetails: boolean
	},
): Omit<Task, 'busy' | 'copied'> => {
	const t = intl.formatMessage
	const failed = ended !== null && ended.error !== null
	const details = failed || alwaysDetails ? (ended?.details ?? ended?.error ?? null) : null
	return {
		id,
		section: uploadSection(ended),
		title: instanceName,
		text:
			ended === null
				? t(sent === null ? publishStages.preparing : publishStages.uploading)
				: (ended.error ?? t(publishStages.pushed)),
		kind: null,
		icon: iconPath === null ? null : { instanceId, path: iconPath },
		placeholder: UploadIcon,
		progress: sent ?? 0,
		overall: sent ?? 0,
		progressLabel: '',
		rate: null,
		eta: '',
		startedAt: Number.MAX_SAFE_INTEGER,
		finishedAt: ended === null || failed ? null : ended.at,
		canceling: false,
		queued: false,
		href: null,
		leave:
			ended === null
				? null
				: {
						label: t(failed ? messages.dismiss : messages.remove),
						message: Message.DismissedPush({ id }),
						disabled: false,
					},
		retry: null,
		reveal: null,
		details: details === null ? null : Message.ClickedDetails({ id, details }),
	}
}

const Panel = (
	h: H,
	intl: VIntl,
	{
		active,
		attention,
		complete,
		rate,
	}: {
		readonly active: ReadonlyArray<Task>
		readonly attention: ReadonlyArray<Task>
		readonly complete: ReadonlyArray<Task>
		readonly rate: string
	},
) => {
	const summary = [
		active.length > 0 &&
			intl.formatMessage(messages.active, { count: useFormatNumber(intl)(active.length) }),
		rate,
	]
		.filter(Boolean)
		.join(' · ')
	return h.div
		.class(
			'flex w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[inherit] bg-surface-3 ring-1 ring-inset ring-surface-5',
		)
		.children(
			h.div
				.class(
					'flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-divider-dark px-4',
				)
				.children(
					h.span
						.class('text-base font-semibold leading-6 text-contrast')
						.children(intl.formatMessage(messages.tasks)),
					summary !== '' &&
						h.span
							.class('text-xs font-medium leading-4 text-secondary tabular-nums')
							.children(summary),
				),
			h.div.class('min-h-0 bg-surface-2').children(
				ScrollFade(h, {
					key: 'list',
					maxHeight: 'min(32rem, max(0px, calc(100dvh - 8rem)))',
					content: h.div.class('flex flex-col gap-2.5 p-3').children(
						[...attention, ...active].map((task) => TaskCard(h, intl, task)),
						complete.length > 0 &&
							h.section
								.key('recent')
								.class('card-shadow flex flex-col rounded-xl bg-surface-4 p-1.5')
								.children(
									h.div.class('flex items-center justify-between pl-2').children(
										h.h3
											.class('m-0 text-sm font-semibold leading-5 text-contrast')
											.children(intl.formatMessage(messages.recent)),
										Tooltip(h, {
											key: 'clear',
											text: intl.formatMessage(messages.clearCompleted),
											trigger: Button(h, {
												type: 'quiet',
												size: 'xs',
												interaction: 'none',
												disabled: complete.some(({ busy }) => busy),
											})
												.class('text-secondary! enabled:hover:text-contrast!')
												.on('click', Message.ClearedCompleted())
												.children(intl.formatMessage(commonMessages.clearButton)),
										}),
									),
									complete.map((task) => RecentTask(h, intl, task, Message.RequestedClose())),
								),
					),
				}),
			),
		)
}
