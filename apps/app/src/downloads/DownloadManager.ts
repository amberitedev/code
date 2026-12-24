import './DownloadManager.css'

import { Where } from '@amberite/client-runtime/instances'
import { InstanceInfo } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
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
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Opener } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { HttpClient } from 'effect/http'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import {
	canCancel,
	CanceledDebugExport,
	ClearedSavedDebugExports,
	type DebugExport,
	DebugExports,
	DismissedDebugExport,
	RevealedDebugExport,
} from '../troubleshooting/debug-exports.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'
import { copyAsPaste } from '../troubleshooting/paste.ts'
import { detailsOf, etaLabel, kindOf, progressLabelOf, rateLabel, textOf } from './run-text.ts'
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
	unknownInstance: {
		id: 'app.action-bar.install.unknown-instance',
		defaultMessage: 'Unknown instance',
	},
	dismiss: { id: 'app.action-bar.install.dismiss', defaultMessage: 'Dismiss' },
	remove: { id: 'app.download-manager.remove', defaultMessage: 'Remove from history' },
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

const SectionId = Schema.Literals(['active', 'attention', 'complete'])

const Message = UiSchema.TaggedEnum({
	RequestedOpen: {},
	RequestedClose: {},
	ToggledSection: { section: SectionId },
	ClickedCancel: { where: Where, executionId: Schema.String },
	ClickedRetry: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	ClickedDetails: { id: Schema.String, details: Schema.String },
	CanceledExport: { id: Schema.String },
	DismissedExport: { id: Schema.String },
	RevealedExport: { id: Schema.String },
	ClearedCompleted: {},
	/** The engine took a cancel, and the run leaves the list once it is undone. */
	Canceled: {},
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

/** Copies a link to why a task failed and opens it. */
class InspectDetails extends Command.Service<InspectDetails>()('downloads/InspectDetails', {
	args: { details: Schema.String },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const opener = yield* Opener.Opener
			const http = yield* HttpClient.HttpClient
			return Effect.fn('InspectDetails')(
				function* ({ details }) {
					const url = yield* copyAsPaste(details)
					if (url !== null) yield* opener.openUrl(url)
				},
				Effect.mapError(({ message }) => message),
				Effect.provideService(HttpClient.HttpClient, http),
			)
		}),
	)
}

/** An install or an export as a row shows it. */
interface Task {
	readonly id: string
	readonly section: typeof SectionId.Type
	readonly title: string
	readonly text: string
	readonly kind: string | null
	readonly icon: { readonly instanceId: string; readonly path: string } | null
	readonly placeholder: typeof BoxIcon
	/** How far the phase it is in is, from 0 to 1; null while it can't tell. */
	readonly progress: number | null
	/** How far the whole task is. */
	readonly overall: number
	readonly progressLabel: string
	readonly rate: number | null
	readonly eta: string
	readonly finishedAt: number | null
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
 * The title bar's download manager: every install still running or waiting on a failure, on this
 * machine and on the account's Cores, and the debug info exports. It is gone while there are none.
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
	}),
	message: Message,
	reads: { intl: I18n, exports: DebugExports },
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
			args: ({ queries }) =>
				located(queries.runs).flatMap(({ where, tracked: { run } }) =>
					run.title === '' && run.instanceId !== null
						? [{ where, instanceId: run.instanceId }]
						: [],
				),
		},
	},
}).make({
	init: () => ({ open: false, folded: [], canceling: [], busy: [], copied: [] }),
	subscriptions: ({ model }) =>
		model.copied.map((id) =>
			Subscription.make('copied', id, (id) =>
				Stream.fromEffect(Effect.as(Effect.sleep('1500 millis'), Message.ForgotCopy({ id }))),
			),
		),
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
			$.evolve({ canceling: [...$.model.canceling, args.executionId] }).run(
				CancelRun.make(args).pipe(
					Command.match({
						onSuccess: () => Message.Canceled(),
						onFailure: (reason) => Message.Failed({ id: args.executionId, reason }),
					}),
				),
			),
		ClickedRetry: ($, args) =>
			$.evolve({
				busy: [...$.model.busy, args.executionId],
				canceling: without($.model.canceling, args.executionId),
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
		ClearedCompleted: ($) => $.send(DebugExports, ClearedSavedDebugExports()),
		Canceled: ($) => $.model,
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
		const tasks = [
			...located(h.queries.runs).map(({ where, tracked }): Task => {
				const { run } = tracked
				const instance = run.instanceId === null ? undefined : instances.get(run.instanceId)
				const what = kindOf(intl, run)
				const name =
					run.title !== ''
						? run.title
						: run.instanceId === null
							? what
							: (instance?.name ?? intl.formatMessage(messages.unknownInstance))
				const title = where._tag === 'Core' ? `${name} (${where.name})` : name
				const failed = run.status._tag === 'Failed'
				// A cancel whose cleanup failed comes back as failed, and can be asked for again.
				const canceling = !failed && model.canceling.includes(run.executionId)
				const icon = run.icon ?? instance?.iconPath ?? null
				const bulk = run.workflow === 'BulkUpdateContent'
				const args = { where, executionId: run.executionId }
				return {
					...state(run.executionId),
					id: run.executionId,
					section: failed ? 'attention' : 'active',
					title,
					text: textOf(intl, run, canceling),
					kind: bulk && name !== what ? what : null,
					icon:
						icon === null ? null : { instanceId: run.instanceId ?? run.executionId, path: icon },
					placeholder: BoxIcon,
					progress: fractionOf(run),
					overall: tracked.overall,
					progressLabel: [progressLabelOf(intl, run), bulk && rateLabel(intl, tracked.rate)]
						.filter(Boolean)
						.join(' · '),
					rate: canceling ? null : tracked.rate,
					eta: canceling ? '' : etaLabel(intl, tracked.eta),
					finishedAt: null,
					leave: {
						label: intl.formatMessage(failed ? messages.dismiss : messages.cancel),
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
		]
		const sectionOf = (section: Task['section']) => tasks.filter((task) => task.section === section)
		const active = sectionOf('active')
		const attention = sectionOf('attention')
		const complete = sectionOf('complete').sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
		const rate = rateLabel(
			intl,
			active.reduce((total, task) => total + (task.rate ?? 0), 0),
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
								.class(...barClass(active, attention))
								.children(Bar(h, intl, active, attention, rate)),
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
			CancelRun.layer,
			RetryRun.layer,
			InspectDetails.layer,
		),
	),
)

type H = Html.H<typeof Message.Type>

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
		progress: progress?.stage === 'exporting' ? fraction : null,
		overall: fraction ?? 0,
		progressLabel:
			progress === null || total === null ? '' : `${bytes(progress.done)} / ${bytes(total)}`,
		rate: null,
		eta: '',
		finishedAt: state._tag === 'Succeeded' ? state.finishedAt : null,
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

/** A circle for finished tasks only, and a bar naming the first task that is not. */
const barClass = (active: ReadonlyArray<Task>, attention: ReadonlyArray<Task>) => [
	'relative isolate flex shrink-0 items-center overflow-hidden border border-solid bg-transparent p-0 text-sm font-medium leading-5 text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
	active.length + attention.length === 0
		? 'size-[34px] justify-center rounded-full'
		: 'h-8 max-w-[min(24rem,40vw)] rounded-xl',
	needsAttention(active, attention) ? 'border-orange' : 'border-surface-5 hover:bg-surface-4',
]

const needsAttention = (active: ReadonlyArray<Task>, attention: ReadonlyArray<Task>) =>
	active.length === 0 && attention.length > 0

const Bar = (
	h: H,
	intl: VIntl,
	active: ReadonlyArray<Task>,
	attention: ReadonlyArray<Task>,
	rate: string,
) => {
	const shown = active[0] ?? attention[0]
	const failed = needsAttention(active, attention)
	const progress = active.reduce((sum, { overall }) => sum + overall, 0) / active.length
	return [
		shown !== undefined &&
			h.span
				.attr('aria-hidden', 'true')
				.class(
					'pointer-events-none absolute inset-0 -z-10 origin-left transition-transform duration-300 ease-out motion-reduce:transition-none',
					failed ? 'bg-highlight-orange' : 'bg-surface-4',
				)
				.style({ transform: `scaleX(${failed ? 1 : progress})` }),
		shown !== undefined &&
			h.span
				.class(
					'flex h-full min-w-0 flex-1 items-center border-0 border-r border-solid px-3',
					failed ? 'border-orange' : 'border-surface-5',
				)
				.children(
					failed
						? CircleAlertIcon(h).class('size-4 shrink-0 text-orange').attr('aria-hidden', 'true')
						: LoaderSpinnerIcon(h).class('size-5 shrink-0').attr('aria-hidden', 'true'),
					h.span.class('ml-1.5 min-w-0 truncate text-contrast').children(shown.title),
					rate !== '' &&
						h.span
							.class('ml-2 w-[8ch] shrink-0 whitespace-nowrap text-right tabular-nums')
							.children(rate),
				),
		h.span
			.class(
				'flex h-full shrink-0 items-center justify-center gap-1',
				shown !== undefined && 'px-3',
			)
			.children(
				DownloadIcon(h)
					.class('size-4 shrink-0', failed && 'text-contrast')
					.attr('aria-hidden', 'true'),
				active.length > 0 &&
					h.span
						.class(
							'flex h-5 min-w-5 items-center justify-center rounded-full border border-solid border-brand bg-brand-highlight px-1 text-xs font-medium leading-4 text-brand tabular-nums',
						)
						.children(useFormatNumber(intl)(active.length)),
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
						trigger: Button(h, { type: 'quiet', size: 'xs' })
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

const Row = (h: H, intl: VIntl, task: Task) => {
	const { id, title, text, icon, leave, reveal, retry, details, busy } = task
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
		h.div
			.class('flex min-w-0 flex-1 flex-col gap-1')
			.children(
				h.span
					.class('truncate text-base font-semibold leading-5 text-contrast')
					.attr('title', title)
					.children(title),
				task.kind !== null &&
					h.span.class('truncate text-xs font-medium leading-4 text-primary').children(task.kind),
				h.div
					.class(
						'flex min-w-0 items-center gap-1 text-xs font-medium leading-4',
						failed ? 'text-red' : 'text-primary',
					)
					.children(
						task.finishedAt !== null &&
							h.span
								.class('shrink-0')
								.children(
									useRelativeTime(intl, { style: 'narrow', numeric: 'always' })(task.finishedAt),
								),
						task.finishedAt !== null && BulletDivider(h).class('shrink-0'),
						h.span.class('truncate').attr('title', text).children(text),
					),
			),
	]
	return h.div
		.key(id)
		.class(
			'flex flex-col gap-2.5 rounded-xl p-1.5',
			task.section === 'complete' && 'hover:bg-surface-4 focus-within:bg-surface-4',
		)
		.children(
			h.div.class('flex items-center justify-between gap-2').children(
				reveal === null
					? h.div.class('flex min-w-0 flex-1 items-center gap-2').children(about)
					: h.button
							.attrs({
								type: 'button',
								'aria-label': intl.formatMessage(messages.openInFolder, { title }),
							})
							.class(
								'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent p-0 text-left text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
							)
							.on('click', reveal)
							.children(about),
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
							progress: task.progress ?? 0,
							waiting: task.progress === null,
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
