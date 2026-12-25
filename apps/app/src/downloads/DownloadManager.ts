import './DownloadManager.css'

import { Where } from '@amberite/client-runtime/instances'
import { InstanceInfo } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { LoadingBars } from '@amberite/client-runtime/queries/playing/LoadingBars'
import { WorkflowName } from '@amberite/contracts/engine'
import { BulletDivider } from '@amberite/ui/components/base/BulletDivider'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { ProgressBar } from '@amberite/ui/components/base/ProgressBar'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { useFormatNumber } from '@amberite/ui/composables/format-number'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import LoaderSpinnerIcon from '@modrinth/assets/icons/loader-spinner.svg?view'
import TextSearchIcon from '@modrinth/assets/icons/text-search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Arr from 'effect/Array'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { InstanceIcon } from '../components/InstanceIcon.ts'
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
	detailsOf,
	etaLabel,
	kindOf,
	progressLabelOf,
	rateLabel,
	textOf,
	titleOf,
} from './run-text.ts'
import { fractionOf, type TrackedRun, TrackedRuns } from './tracked-runs.ts'

const messages = defineMessages({
	title: { id: 'app.download-manager.title', defaultMessage: 'Download manager' },
	show: { id: 'app.download-manager.show-tasks', defaultMessage: 'Show tasks' },
	hide: { id: 'app.download-manager.hide-tasks', defaultMessage: 'Hide tasks' },
	tasks: { id: 'app.download-manager.tasks', defaultMessage: 'Tasks' },
	active: { id: 'app.download-manager.active', defaultMessage: 'Active' },
	attention: { id: 'app.download-manager.attention', defaultMessage: 'Needs attention' },
	complete: { id: 'app.download-manager.complete', defaultMessage: 'Complete' },
	clearCompleted: {
		id: 'app.download-manager.clear-completed',
		defaultMessage: 'Clear all completed tasks',
	},
	clearAll: { id: 'button.clear-all', defaultMessage: 'Clear all' },
	empty: { id: 'app.download-manager.no-tasks', defaultMessage: 'No tasks' },
	rate: { id: 'app.download-manager.estimated-rate', defaultMessage: 'Estimated download speed' },
	eta: {
		id: 'app.download-manager.eta',
		defaultMessage: 'Estimated time remaining for this download',
	},
	cancel: { id: 'app.download-manager.cancel', defaultMessage: 'Cancel installation' },
	retry: { id: 'app.action-bar.install.retry', defaultMessage: 'Retry' },
	inspectDetails: {
		id: 'app.action-bar.install.inspect-details',
		defaultMessage: 'Inspect details',
	},
	copied: { id: 'app.action-bar.install.copied-details', defaultMessage: 'Copied' },
	dismiss: { id: 'app.action-bar.install.dismiss', defaultMessage: 'Dismiss' },
	remove: { id: 'app.download-manager.remove', defaultMessage: 'Remove from history' },
	openInstance: {
		id: 'app.download-manager.open-instance-label',
		defaultMessage: 'Open instance: {title}',
	},
	openInFolder: {
		id: 'app.download-manager.open-in-folder-label',
		defaultMessage: 'Open in folder: {title}',
	},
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

const SectionId = Schema.Literals(['active', 'attention', 'complete'])

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	ToggledSection: { section: SectionId },
	ClickedCancel: { where: Where, executionId: Schema.String },
	ClickedRetry: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	/** Undoes a failed run, whose row then goes. */
	ClickedDismiss: { where: Where, executionId: Schema.String },
	RemovedRun: { executionId: Schema.String },
	Celebrated: { id: Schema.String },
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

/** An install, an export or a push as a row shows it. */
interface Task {
	readonly id: string
	readonly section: typeof SectionId.Type
	readonly title: string
	readonly text: string
	readonly kind: string | null
	readonly icon: { readonly instanceId: string; readonly path: string } | null
	readonly placeholder: typeof BoxIcon
	/** How far the phase it is in is, from 0 to 1. */
	readonly progress: number
	/** Its phase can't tell how far it is. */
	readonly waiting: boolean
	/** How far the whole task is. */
	readonly overall: number
	readonly progressLabel: string
	readonly rate: number | null
	readonly eta: string
	readonly startedAt: number
	readonly finishedAt: number | null
	/** Its success still has to show in the bar. */
	readonly celebrating: boolean
	/** Its instance's page, once that is installed. */
	readonly href: string | null
	readonly busy: boolean
	/** Cancels, dismisses or removes the row. */
	readonly leave: {
		readonly label: string
		readonly message: typeof Message.Type
		readonly disabled: boolean
	} | null
	readonly retry: typeof Message.Type | null
	readonly reveal: typeof Message.Type | null
	readonly details: string | null
	readonly copied: boolean
}

/**
 * The title bar's download manager: every install, on this machine and on the account's
 * Cores, the debug info exports and the pushes. It is gone while there are none.
 */
export const DownloadManagerNoDeps = Html.component({
	name: 'DownloadManager',
	model: Schema.Struct({
		open: Schema.Boolean,
		folded: Schema.Array(SectionId),
		/** The runs a cancel is out for. */
		canceling: Schema.Array(Schema.String),
		/** The tasks a retry or a copy is out for. */
		busy: Schema.Array(Schema.String),
		copied: Schema.Array(Schema.String),
		/** The runs taken off the list, unless they fail again. */
		dismissed: Schema.Array(Schema.String),
		/** The finished runs whose success the bar has shown. */
		celebrated: Schema.Array(Schema.String),
	}),
	message: Message,
	reads: { intl: I18n, exports: DebugExports, pushes: Pushes },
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
		folded: [],
		canceling: [],
		busy: [],
		copied: [],
		dismissed: [],
		celebrated: [],
	}),
	subscriptions: ({ model, queries }) => {
		const runs = located(queries.runs)
		const active = runs.some(
			({ tracked: { run, finishedAt } }) => finishedAt === null && run.status._tag === 'Running',
		)
		return [
			...model.copied.map((id) =>
				Subscription.make('copied', id, (id) =>
					Stream.fromEffect(Effect.as(Effect.sleep('1500 millis'), Message.ForgotCopy({ id }))),
				),
			),
			...runs
				.filter(({ tracked }) => isCelebrating(model, tracked))
				.map(({ tracked: { run } }) =>
					Subscription.make('celebrated', [run.executionId, active ? 500 : 1000], ([id, millis]) =>
						Stream.fromEffect(Effect.as(Effect.sleep(millis), Message.Celebrated({ id }))),
					),
				),
		]
	},
	update: {
		RequestedOpen: ($) => $.evolve({ open: true }),
		RequestedClose: ($) => $.evolve({ open: false }),
		ToggledSection: ($, { section }) =>
			$.evolve({
				folded: $.model.folded.includes(section)
					? without($.model.folded, section)
					: [...$.model.folded, section],
			}),
		ClickedCancel: ($, args) =>
			$.evolve({ canceling: [...$.model.canceling, args.executionId] }).run(cancel(args)),
		ClickedDismiss: ($, args) =>
			$.evolve({
				canceling: [...$.model.canceling, args.executionId],
				dismissed: [...$.model.dismissed, args.executionId],
				busy: [...$.model.busy, args.executionId],
			}).run(cancel(args)),
		RemovedRun: ($, { executionId }) =>
			$.evolve({ dismissed: [...$.model.dismissed, executionId] }),
		Celebrated: ($, { id }) => $.evolve({ celebrated: [...$.model.celebrated, id] }),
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
			.filter(
				({ tracked: { run, finishedAt } }) =>
					finishedAt === null || !model.dismissed.includes(run.executionId),
			)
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
				// A cancel whose cleanup failed comes back as failed, and can be asked for again.
				const canceling = !failed && model.canceling.includes(run.executionId)
				const icon = run.icon ?? instance?.iconPath ?? null
				const bulk = run.workflow === 'BulkUpdateContent'
				const args = { where, executionId: run.executionId }
				return {
					...state(run.executionId),
					id: run.executionId,
					section: done ? 'complete' : failed ? 'attention' : 'active',
					title,
					text: textOf(intl, tracked, canceling),
					kind: bulk && items !== null && (!done || canceling) ? kindOf(intl, tracked) : null,
					icon:
						icon === null ? null : { instanceId: run.instanceId ?? run.executionId, path: icon },
					placeholder: BoxIcon,
					progress: fractionOf(run) ?? 0,
					overall: tracked.overall,
					progressLabel: [progressLabelOf(intl, run), bulk && rateLabel(intl, tracked.rate)]
						.filter(Boolean)
						.join(' · '),
					rate: canceling ? null : tracked.rate,
					eta: canceling ? '' : etaLabel(intl, tracked.eta),
					waiting: fractionOf(run) === null && !canceling,
					startedAt,
					finishedAt,
					celebrating: isCelebrating(model, tracked),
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
					details: failed || alwaysDetails ? detailsOf(run, title) : null,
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
		// The bar follows its first task until that one is done, and shows that before the next.
		const done = complete.find(
			(task) => task.celebrating && active.every(({ startedAt }) => startedAt >= task.startedAt),
		)
		const manager = () =>
			Popover(h, {
				key: 'tasks',
				props: {
					open: model.open,
					side: 'bottom',
					align: 'end',
					sideOffset: 4,
					collisionPadding: 8,
				},
				onEmit: {
					RequestedOpen: () => Message.RequestedOpen(),
					RequestedClose: () => Message.RequestedClose(),
					Settled: () => undefined,
				},
				view: (popover) =>
					h.span.class('contents').children(
						Tooltip(h, {
							key: 'bar',
							text: intl.formatMessage(messages.title),
							side: 'bottom',
							trigger: popover
								.trigger({ element: h.button })
								.attr('aria-label', intl.formatMessage(model.open ? messages.hide : messages.show))
								.class(...barClass(done, active, attention))
								.children(Bar(h, intl, { done, active, attention, rate })),
						}),
						popover.portal(h.div)?.children(
							popover
								.positioner(h.div.key('positioner').class('v-popper--theme-dropdown'))
								.children(
									popover
										.popup(
											h.div.class(
												'floating-menu download-manager-popper flex w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden bg-surface-3 outline-none ring-1 ring-inset ring-surface-5',
											),
										)
										.attr('aria-label', intl.formatMessage(messages.tasks))
										.children(
											h.div
												.class(
													'flex h-14 shrink-0 items-center gap-2 p-4 shadow-[inset_0_-1px_0_var(--surface-5)]',
												)
												.children(
													h.span
														.class('text-base font-semibold leading-6 text-contrast')
														.children(intl.formatMessage(messages.tasks)),
													active.length > 0 &&
														h.span
															.class(
																'flex h-6 min-w-6 items-center justify-center rounded-full border border-solid border-brand bg-brand-highlight px-1 text-sm font-semibold leading-[18px] text-brand tabular-nums',
															)
															.children(useFormatNumber(intl)(active.length)),
													rate !== '' &&
														HoverTip(h, {
															key: 'rate',
															text: intl.formatMessage(messages.rate),
															labelled: false,
															trigger: h.span
																.class('text-sm font-medium leading-5 text-primary tabular-nums')
																.children(rate),
														}),
												),
											ScrollFade(h, {
												key: 'list',
												maxHeight: 'min(32rem, max(0px, calc(100dvh - 8rem)))',
												content: h.div.class('flex flex-col gap-4 p-2.5').children(
													tasks.length === 0
														? h.p
																.class('m-0 p-1.5 text-sm text-primary')
																.children(intl.formatMessage(messages.empty))
														: (
																[
																	['active', active],
																	['attention', attention],
																	['complete', complete],
																] as const
															)
																.filter(([, each]) => each.length > 0)
																.flatMap(([id, each], index, { length }) => [
																	index > 0 &&
																		h.div.key(`${id}:divider`).class('h-px shrink-0 bg-surface-5'),
																	Section(h, intl, {
																		id,
																		tasks: each,
																		folded: model.folded.includes(id),
																		first: index === 0,
																		last: index === length - 1,
																	}),
																]),
												),
											}),
										),
								),
						),
					),
			})
		return h.div.class('contents').children((tasks.length > 0 || model.open) && manager())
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

const isCelebrating = (
	model: {
		readonly canceling: ReadonlyArray<string>
		readonly dismissed: ReadonlyArray<string>
		readonly celebrated: ReadonlyArray<string>
	},
	{ run: { executionId }, finishedAt }: TrackedRun,
) =>
	finishedAt !== null &&
	![model.canceling, model.dismissed, model.celebrated].some((ids) => ids.includes(executionId))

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
		section:
			state._tag === 'Running' ? 'active' : state._tag === 'Failed' ? 'attention' : 'complete',
		title: instance?.name ?? t(troubleshootingMessages.exportDebugInfo),
		text:
			state._tag === 'Failed'
				? state.error
				: state._tag === 'Succeeded'
					? (path.split(/[/\\]/).pop() ?? path)
					: t(exportStages[progress?.stage ?? 'preparing']),
		kind: null,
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
		waiting: progress?.stage !== 'exporting' || fraction === null,
		// Nothing says when an export or a push began, so they come after the installs.
		startedAt: Number.MAX_SAFE_INTEGER,
		finishedAt: state._tag === 'Succeeded' ? state.finishedAt : null,
		celebrating: false,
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
		details: state._tag === 'Failed' ? state.error : null,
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
	return {
		id,
		section: ended === null ? 'active' : failed ? 'attention' : 'complete',
		title: instanceName,
		text:
			ended === null
				? t(sent === null ? publishStages.preparing : publishStages.uploading)
				: (ended.error ?? t(publishStages.pushed)),
		kind: null,
		icon: iconPath === null ? null : { instanceId, path: iconPath },
		placeholder: UploadIcon,
		progress: sent ?? 0,
		waiting: sent === null,
		overall: sent ?? 0,
		progressLabel: '',
		rate: null,
		eta: '',
		startedAt: Number.MAX_SAFE_INTEGER,
		finishedAt: ended === null || failed ? null : ended.at,
		celebrating: false,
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
		details: ended !== null && (failed || alwaysDetails) ? (ended.details ?? ended.error) : null,
	}
}

/** A circle for finished tasks only, and a bar naming the first task that is not. */
const barClass = (
	done: Task | undefined,
	active: ReadonlyArray<Task>,
	attention: ReadonlyArray<Task>,
) => [
	'relative isolate flex shrink-0 items-center overflow-hidden border border-solid bg-transparent p-0 text-sm font-medium leading-5 text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
	done === undefined && active.length + attention.length === 0
		? 'size-[34px] justify-center rounded-full'
		: 'h-8 max-w-[min(24rem,40vw)] rounded-xl',
	done !== undefined
		? 'border-brand'
		: needsAttention(active, attention)
			? 'border-orange'
			: 'border-surface-5 hover:bg-surface-4',
]

const needsAttention = (active: ReadonlyArray<Task>, attention: ReadonlyArray<Task>) =>
	active.length === 0 && attention.length > 0

const Bar = (
	h: H,
	intl: VIntl,
	{
		done,
		active,
		attention,
		rate,
	}: {
		/** The task that just finished. */
		readonly done: Task | undefined
		readonly active: ReadonlyArray<Task>
		readonly attention: ReadonlyArray<Task>
		readonly rate: string
	},
) => {
	const shown = done ?? active[0] ?? attention[0]
	const look =
		done !== undefined ? 'complete' : needsAttention(active, attention) ? 'failed' : 'running'
	const highlighted = look !== 'running'
	const progress = active.reduce((sum, { overall }) => sum + overall, 0) / active.length
	const count = useFormatNumber(intl)(active.length)
	return [
		shown !== undefined &&
			h.span
				.attr('aria-hidden', 'true')
				.class(
					'pointer-events-none absolute inset-0 -z-10 origin-left transition-transform duration-300 ease-out motion-reduce:transition-none',
					{
						complete: 'bg-highlight-green',
						failed: 'bg-highlight-orange',
						running: 'bg-surface-4',
					}[look],
				)
				.style({ transform: `scaleX(${highlighted ? 1 : progress})` }),
		shown !== undefined &&
			h.span
				.class(
					'flex h-full min-w-0 flex-1 items-center border-0 border-r border-solid px-3',
					{ complete: 'border-brand', failed: 'border-orange', running: 'border-surface-5' }[look],
				)
				.children(
					h.span
						.class('relative flex size-4 shrink-0 items-center justify-center')
						.attr('aria-hidden', 'true')
						.children(
							h.span
								.key(look)
								.class('download-bar-icon absolute flex')
								.children(
									look === 'complete'
										? CheckIcon(h).class('size-4 text-brand')
										: look === 'failed'
											? CircleAlertIcon(h).class('size-4 text-orange')
											: LoaderSpinnerIcon(h).class('size-5'),
								),
						),
					h.span
						.key(`${shown.id}:${shown.title}`)
						.class('download-bar-text ml-1.5 min-w-0 truncate text-contrast')
						.children(shown.title),
					look === 'running' &&
						h.span
							.key('rate')
							.class(
								'download-bar-rate shrink-0 overflow-hidden whitespace-nowrap text-right tabular-nums',
								rate !== '' && 'download-bar-rate--known',
							)
							.children(h.span.class('inline-block w-[8ch]').children(rate)),
				),
		h.span
			.class(
				'flex h-full shrink-0 items-center justify-center gap-1',
				shown !== undefined && 'px-3',
			)
			.children(
				DownloadIcon(h)
					.class('size-4 shrink-0', highlighted && 'text-contrast')
					.attr('aria-hidden', 'true'),
				active.length > 0 &&
					h.span
						.class(
							'flex h-5 min-w-5 items-center justify-center overflow-hidden rounded-full border border-solid border-brand bg-brand-highlight px-1 text-xs font-medium leading-4 text-brand tabular-nums',
						)
						.children(h.span.key(count).class('download-bar-text').children(count)),
				attention.length > 0 &&
					h.span
						.class('flex')
						.attrs({ role: 'img', 'aria-label': intl.formatMessage(messages.attention) })
						.attr('title', intl.formatMessage(messages.attention))
						.children(CircleAlertIcon(h).class('size-4 text-orange')),
			),
	]
}

const Section = (
	h: H,
	intl: VIntl,
	{
		id,
		tasks,
		folded,
		first,
		last,
	}: {
		readonly id: Task['section']
		readonly tasks: ReadonlyArray<Task>
		readonly folded: boolean
		readonly first: boolean
		readonly last: boolean
	},
) =>
	h.section
		.key(id)
		.class('flex flex-col')
		.children(
			h.div.class('flex items-center gap-2', first && 'pt-1.5', last && 'pb-1.5').children(
				h.button
					.attrs({ type: 'button', 'aria-expanded': folded ? 'false' : 'true' })
					.class(
						'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-1.5 text-sm font-medium leading-5 text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
					)
					.on('click', Message.ToggledSection({ section: id }))
					.children(
						DropdownIcon(h)
							.class('size-4 shrink-0 transition-transform', folded && '-rotate-90')
							.attr('aria-hidden', 'true'),
						intl.formatMessage(messages[id]),
					),
				id === 'complete' &&
					Tooltip(h, {
						key: 'clear',
						text: intl.formatMessage(messages.clearCompleted),
						trigger: Button(h, {
							type: 'quiet',
							size: 'xs',
							disabled: tasks.some(({ busy }) => busy),
						})
							.class('shrink-0')
							.attr('aria-label', intl.formatMessage(messages.clearCompleted))
							.on('click', Message.ClearedCompleted())
							.children(intl.formatMessage(messages.clearAll)),
					}),
			),
			Collapsible(h, {
				key: `rows:${id}`,
				props: { collapsed: folded },
				slots: {
					body: h.div
						.class('flex flex-col', !last && 'pt-1.5', id === 'complete' ? 'gap-2' : 'gap-1.5')
						.children(tasks.map((task) => Row(h, intl, task))),
				},
			}),
		)

/** A line of text that shows whole on hover when it is cut off. */
const Line = (h: H, key: string, text: string, className: string) =>
	Tooltip(h, {
		key: `${key}:${text}`,
		text,
		truncated: true,
		trigger: h.a.class('block min-w-0 truncate', className).children(text),
	})

const Row = (h: H, intl: VIntl, task: Task) => {
	const { id, title, text, icon, leave, reveal, href, retry, details, busy } = task
	const failed = task.section === 'attention'
	const about = [
		icon === null
			? h.div
					.key('icon')
					.class(
						'flex size-9 shrink-0 items-center justify-center rounded-xl border border-solid border-surface-5 bg-purple/10',
					)
					.children(task.placeholder(h).class('size-6 text-primary').attr('aria-hidden', 'true'))
			: InstanceIcon(h, {
					key: `icon:${id}`,
					props: {
						instanceId: icon.instanceId,
						name: title,
						iconPath: icon.path,
						size: '36px',
						noShadow: true,
						class: '!rounded-xl border border-solid border-surface-5',
					},
				}),
		h.div.class('flex min-w-0 flex-1 flex-col gap-1').children(
			Line(h, `title:${id}`, title, 'text-base font-semibold leading-5 text-contrast'),
			task.kind !== null &&
				h.span.class('truncate text-xs font-medium leading-4 text-primary').children(task.kind),
			h.div
				.class(
					'flex min-w-0 items-center gap-1 text-xs font-medium leading-4',
					failed ? 'text-red' : 'text-primary',
				)
				.children(
					task.finishedAt !== null &&
						h.time
							.attr('datetime', DateTime.formatIso(DateTime.makeUnsafe(task.finishedAt)))
							.class('shrink-0')
							.children(
								useRelativeTime(intl, { style: 'narrow', numeric: 'always' })(task.finishedAt),
							),
					task.finishedAt !== null && BulletDivider(h).class('shrink-0'),
					Line(h, `text:${id}`, text, 'text-inherit'),
				),
		),
	]
	const rowClass =
		'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent p-0 text-left text-inherit no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand'
	return h.div
		.key(id)
		.attr('aria-busy', busy ? 'true' : undefined)
		.class(
			'flex flex-col gap-2.5 rounded-xl p-1.5',
			task.section === 'complete' && 'hover:bg-surface-4 focus-within:bg-surface-4',
		)
		.children(
			h.div.class('flex items-center justify-between gap-2').children(
				href !== null
					? h.a
							.attrs({ href, 'aria-label': intl.formatMessage(messages.openInstance, { title }) })
							.class(rowClass)
							.on('click', Message.RequestedClose())
							.children(about)
					: reveal !== null
						? h.button
								.attrs({
									type: 'button',
									'aria-label': intl.formatMessage(messages.openInFolder, { title }),
								})
								.class(rowClass)
								.on('click', reveal)
								.children(about)
						: h.div.class('flex min-w-0 flex-1 items-center gap-2').children(about),
				leave !== null &&
					Tooltip(h, {
						key: `leave:${id}`,
						text: leave.label,
						trigger: IconButton(h, {
							label: leave.label,
							type: 'quiet',
							size: 'sm',
							disabled: busy || leave.disabled,
						})
							.on('click', leave.message)
							.children(
								task.section === 'complete' ? TrashIcon(h) : XIcon(h).class('text-primary'),
							),
					}),
			),
			task.section === 'active' &&
				h.div.class('flex flex-col gap-2').children(
					h.div.class('download-manager-progress').children(
						ProgressBar(h, {
							key: `progress:${id}`,
							progress: task.progress,
							waiting: task.waiting,
							label: `${title}: ${text}`,
							fullWidth: true,
						}),
					),
					(task.progressLabel !== '' || task.eta !== '') &&
						h.div
							.class(
								'flex items-center justify-between gap-2 text-xs font-medium leading-4 text-primary tabular-nums',
							)
							.children(
								h.span.children(task.progressLabel),
								task.eta !== '' &&
									HoverTip(h, {
										key: `eta:${id}`,
										text: intl.formatMessage(messages.eta),
										labelled: false,
										trigger: h.span.class('pr-2').children(task.eta),
									}),
							),
				),
			(retry !== null || details !== null) &&
				h.div.class('flex flex-wrap items-center gap-1').children(
					details !== null &&
						Button(h, { type: 'outlined', size: 'xs', disabled: busy })
							.on('click', Message.ClickedDetails({ id, details }))
							.children(
								task.copied ? CheckIcon(h) : TextSearchIcon(h),
								intl.formatMessage(task.copied ? messages.copied : messages.inspectDetails),
							),
					retry !== null &&
						Button(h, { type: 'colored', color: 'brand', size: 'xs', disabled: busy })
							.on('click', retry)
							.children(UpdatedIcon(h), intl.formatMessage(messages.retry)),
				),
		)
}
