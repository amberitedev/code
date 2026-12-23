import { type InstallPhaseId, WorkflowName, type WorkflowRun } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { InstanceInfo } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { Workflows } from '@amberite/client-runtime/queries/workflows'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ProgressBar } from '@amberite/ui/components/base/ProgressBar'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import {
	canCancel,
	CanceledDebugExport,
	type DebugExport,
	DebugExports,
	DismissedDebugExport,
	RevealedDebugExport,
} from '../troubleshooting/debug-exports.ts'
import { troubleshootingMessages } from '../troubleshooting/messages.ts'

const messages = defineMessages({
	show: { id: 'app.download-manager.show-tasks', defaultMessage: 'Show tasks' },
	tasks: { id: 'app.download-manager.tasks', defaultMessage: 'Tasks' },
	active: { id: 'app.download-manager.active-count', defaultMessage: '{count} active' },
	cancel: { id: 'app.download-manager.cancel', defaultMessage: 'Cancel installation' },
	retry: { id: 'app.action-bar.install.retry', defaultMessage: 'Retry' },
	failed: { id: 'app.download-manager.failed', defaultMessage: 'Failed' },
	empty: { id: 'app.download-manager.empty', defaultMessage: 'No tasks are running.' },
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

/** What a run makes, for its title until it has an instance to name it. */
const kinds = defineMessages({
	CreateInstance: { id: 'app.download-manager.new-instance', defaultMessage: 'New instance' },
	CreateModpackInstance: { id: 'app.download-manager.modpack', defaultMessage: 'Modpack' },
	CreateSharedInstance: {
		id: 'app.download-manager.shared-instance',
		defaultMessage: 'Shared instance',
	},
	ImportInstance: {
		id: 'app.download-manager.imported-instance',
		defaultMessage: 'Imported instance',
	},
	CopyInstance: {
		id: 'app.download-manager.duplicated-instance',
		defaultMessage: 'Duplicated instance',
	},
	InstallExistingInstance: {
		id: 'app.download-manager.instance-installation',
		defaultMessage: 'Instance installation',
	},
	InstallPackToExistingInstance: {
		id: 'app.download-manager.modpack-installation',
		defaultMessage: 'Modpack installation',
	},
	ApplyShare: {
		id: 'app.download-manager.shared-instance-update',
		defaultMessage: 'Shared instance update',
	},
	BulkUpdateContent: {
		id: 'app.download-manager.bulk-update-content',
		defaultMessage: 'Updating {count, plural, one {# item} other {# items}}',
	},
} satisfies Record<WorkflowName, unknown>)

const phases = defineMessages({
	preparing_instance: {
		id: 'app.install.phase.preparing_instance',
		defaultMessage: 'Queued to install',
	},
	resolving_pack: { id: 'app.install.phase.resolving_pack', defaultMessage: 'Resolving content' },
	downloading_pack_file: {
		id: 'app.install.phase.downloading_pack_file',
		defaultMessage: 'Downloading pack file',
	},
	reading_pack_manifest: {
		id: 'app.install.phase.reading_pack_manifest',
		defaultMessage: 'Reading pack manifest',
	},
	downloading_content: {
		id: 'app.install.phase.downloading_content',
		defaultMessage: 'Downloading content',
	},
	extracting_overrides: {
		id: 'app.install.phase.extracting_overrides',
		defaultMessage: 'Extracting overrides',
	},
	resolving_minecraft: {
		id: 'app.install.phase.resolving_minecraft',
		defaultMessage: 'Resolving Minecraft',
	},
	resolving_loader: {
		id: 'app.install.phase.resolving_loader',
		defaultMessage: 'Resolving loader',
	},
	preparing_java: { id: 'app.install.phase.preparing_java', defaultMessage: 'Preparing Java' },
	downloading_minecraft: {
		id: 'app.install.phase.downloading_minecraft',
		defaultMessage: 'Downloading Minecraft',
	},
	running_loader_processors: {
		id: 'app.install.phase.running_loader_processors',
		defaultMessage: 'Running loader processors',
	},
	finalizing: { id: 'app.install.phase.finalizing', defaultMessage: 'Finalizing' },
	rolling_back: { id: 'app.install.phase.rolling_back', defaultMessage: 'Rolling back' },
} satisfies Record<InstallPhaseId, unknown>)

const Message = UiSchema.TaggedEnum({
	ClickedCancel: { where: Where, executionId: Schema.String },
	ClickedRetry: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	CanceledExport: { id: Schema.String },
	DismissedExport: { id: Schema.String },
	RevealedExport: { id: Schema.String },
	Finished: {},
	Failed: { reason: Schema.String },
})

/** Stops a run, even mid-download, and undoes what it did. */
class CancelRun extends Command.Service<CancelRun>()('downloads/CancelRun', {
	args: { where: Where, executionId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, executionId }) =>
					onEngine(where, (engine) => engine.CancelWorkflow({ executionId })).pipe(
						Effect.match({
							onSuccess: () => Message.Finished(),
							onFailure: (error) => Message.Failed({ reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Runs a failed run's failed step again. */
class RetryRun extends Command.Service<RetryRun>()('downloads/RetryRun', {
	args: { where: Where, executionId: Schema.String, workflow: WorkflowName },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, executionId, workflow }) =>
					onEngine(where, (engine) => engine[`${workflow}Resume`]({ executionId })).pipe(
						Effect.match({
							onSuccess: () => Message.Finished(),
							onFailure: (error) => Message.Failed({ reason: error.message }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** A run and the engine it runs on. */
type Located = { readonly where: Where; readonly run: WorkflowRun }

/**
 * The title bar's tasks: every install still running or waiting on a failure, on this machine and
 * on the account's Cores, as each engine reports them, with cancel and retry. The debug info exports
 * are listed with them, and stay once saved so a click can show the file.
 */
export const DownloadManager = Html.component({
	name: 'DownloadManager',
	model: Schema.Struct({}),
	message: Message,
	reads: { intl: I18n, exports: DebugExports },
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		runs: {
			queryMany: Workflows,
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
				located(queries.runs).flatMap(({ where, run }) =>
					run.title === '' && run.instanceId !== null
						? [{ where, instanceId: run.instanceId }]
						: [],
				),
		},
	},
})
	.make({
		init: () => ({}),
		update: {
			ClickedCancel: ($, args) => $.run(CancelRun.make(args)),
			ClickedRetry: ($, args) => $.run(RetryRun.make(args)),
			CanceledExport: ($, { id }) => $.send(DebugExports, CanceledDebugExport({ id })),
			DismissedExport: ($, { id }) => $.send(DebugExports, DismissedDebugExport({ id })),
			RevealedExport: ($, { id }) => $.send(DebugExports, RevealedDebugExport({ id })),
			Finished: ($) => $.model,
			Failed: ($, { reason }) =>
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
		},
		view: (h) => {
			const intl = h.reads.intl
			const all = located(h.queries.runs)
			const runs = all.map(({ run }) => run)
			const names = new Map(
				h.queries.instances.flatMap(({ args, result }) =>
					AsyncResult.isSuccess(result) ? [[args.instanceId, result.value.name] as const] : [],
				),
			)
			const titleOf = ({ where, run }: Located) => {
				const title =
					run.title !== ''
						? run.title
						: run.instanceId === null
							? intl.formatMessage(kinds[run.workflow], { count: run.progress?.total ?? 0 })
							: (names.get(run.instanceId) ?? intl.formatMessage(messages.unknownInstance))
				return where._tag === 'Core' ? `${title} (${where.name})` : title
			}
			const running = runs.filter((run) => run.status._tag === 'Running')
			const { exports } = h.reads.exports
			const exporting = exports.filter(({ state }) => state._tag === 'Running')
			const overall = progressOf([...running.map(fractionOf), ...exporting.map(exportFractionOf)])
			const failed =
				runs.some((run) => run.status._tag === 'Failed') ||
				exports.some(({ state }) => state._tag === 'Failed')
			// A saved export waits in the list without calling for attention.
			const pending = all.length + exports.filter(({ state }) => state._tag !== 'Succeeded').length
			const active = running.length + exporting.length
			return FloatingMenu(h, {
				key: 'downloads',
				props: {
					label: intl.formatMessage(messages.show),
					align: 'end',
					// Idle, it is the bare icon, so the title bar keeps its shape when a run starts.
					class:
						pending === 0
							? 'inline-flex size-9 items-center justify-center rounded-full border-0 bg-transparent p-0 text-primary transition-colors hover:bg-surface-4 active:bg-surface-5'
							: 'inline-flex h-9 items-center gap-2 rounded-full border-0 bg-surface-4 px-3 text-sm font-medium text-primary tabular-nums hover:bg-surface-5',
					panelClass: '!p-0 overflow-hidden',
				},
				slots: {
					default: [
						DownloadIcon(h).class('size-4'),
						failed && h.span.class('size-1.5 rounded-full bg-red').attr('aria-hidden', 'true'),
						pending > 0 && (overall === null ? `${pending}` : `${Math.round(overall * 100)}%`),
					],
					popper: h.div
						.attr('role', 'dialog')
						.attr('aria-label', intl.formatMessage(messages.tasks))
						.class('flex w-[360px] max-w-[calc(100vw-2rem)] flex-col bg-surface-3')
						.children(
							h.div
								.class(
									'flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-divider-dark px-4',
								)
								.children(
									h.span
										.class('text-base font-semibold leading-6 text-contrast')
										.children(intl.formatMessage(messages.tasks)),
									active > 0 &&
										h.span
											.class('text-xs font-medium leading-4 text-secondary tabular-nums')
											.children(intl.formatMessage(messages.active, { count: active })),
								),
							h.div
								.class('flex max-h-[60vh] flex-col gap-2 overflow-y-auto bg-surface-2 p-2')
								.children(
									all.length + exports.length === 0
										? h.p
												.class('m-0 p-2 text-sm text-secondary')
												.children(intl.formatMessage(messages.empty))
										: [
												...all.map((located) => Run(h, intl, located, titleOf(located))),
												...exports.map((each) => Export(h, intl, each)),
											],
								),
						),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				AccountCores.layer,
				Workflows.layer,
				InstanceInfo.layer,
				CancelRun.layer,
				RetryRun.layer,
			),
		),
	)

type H = Html.H<typeof Message.Type>

const fractionOf = ({ progress }: WorkflowRun) =>
	progress === null || progress.total === 0 ? null : Math.min(progress.current / progress.total, 1)

const exportFractionOf = ({ state }: DebugExport) =>
	state._tag !== 'Running' ||
	state.progress === null ||
	state.progress.stage !== 'exporting' ||
	state.progress.total === null ||
	state.progress.total === 0
		? null
		: Math.min(state.progress.done / state.progress.total, 0.99)

/** How far the tasks that report progress are, together, from 0 to 1; null when none does. */
const progressOf = (tasks: ReadonlyArray<number | null>) => {
	const fractions = tasks.filter((fraction) => fraction !== null)
	return fractions.length === 0
		? null
		: fractions.reduce((sum, fraction) => sum + fraction, 0) / fractions.length
}

/** Every run each engine answered with, with the engine it runs on. */
const located = (
	runs: ReadonlyArray<{
		readonly args: { readonly where: Where }
		readonly result: AsyncResult.AsyncResult<ReadonlyArray<WorkflowRun>, unknown>
	}>,
): ReadonlyArray<Located> =>
	runs.flatMap(({ args: { where }, result }) =>
		AsyncResult.isSuccess(result) ? result.value.map((run) => ({ where, run })) : [],
	)

/** One run, as the old download manager's job card drew a running or failed one. */
const Run = (h: H, intl: VIntl, { where, run }: Located, title: string) => {
	const cancel = intl.formatMessage(messages.cancel)
	const fraction = fractionOf(run)
	const phase = intl.formatMessage(phases[run.phase])
	return h.div
		.key(run.executionId)
		.class('card-shadow flex flex-col gap-3 rounded-xl bg-surface-4 p-3')
		.children(
			h.div.class('flex items-center gap-2').children(
				Avatar(h, {
					key: `icon:${run.executionId}`,
					props: {
						src: null,
						alt: title,
						size: '36px',
						tintBy: run.instanceId ?? run.executionId,
						noShadow: true,
					},
				}),
				h.div
					.class('flex min-w-0 flex-1 flex-col gap-0.5')
					.children(
						h.span.class('truncate text-sm font-semibold leading-5 text-contrast').children(title),
						run.status._tag === 'Failed' &&
							h.span
								.class('flex min-w-0 items-center gap-1.5 text-xs leading-4 text-secondary')
								.children(
									h.span.class('size-1.5 shrink-0 rounded-full bg-red').attr('aria-hidden', 'true'),
									h.span
										.class('shrink-0 font-semibold text-contrast')
										.children(intl.formatMessage(messages.failed)),
									h.span.class('truncate').children(run.status.error.message),
								),
					),
				h.div.class('flex shrink-0 items-center gap-1.5').children(
					run.status._tag === 'Failed' &&
						Button(h, { size: 'xs' })
							.on(
								'click',
								Message.ClickedRetry({
									where,
									executionId: run.executionId,
									workflow: run.workflow,
								}),
							)
							.children(intl.formatMessage(messages.retry)),
					IconButton(h, { label: cancel, size: 'xs' })
						.attr('title', cancel)
						.on('click', Message.ClickedCancel({ where, executionId: run.executionId }))
						.children(XIcon(h)),
				),
			),
			run.status._tag === 'Running' &&
				h.div.class('flex flex-col gap-2').children(
					ProgressBar(h, {
						key: `progress:${run.executionId}`,
						progress: fraction ?? 0,
						waiting: fraction === null,
						gradientBorder: false,
						fullWidth: true,
						label: `${title}: ${phase}`,
						labelClass: 'sr-only',
					}),
					h.div
						.class(
							'flex items-center justify-between gap-2 text-xs font-medium leading-4 text-primary tabular-nums',
						)
						.children(
							h.span.class('truncate').children(phase),
							run.progress !== null &&
								run.progress.total > 0 &&
								h.span.children(`${run.progress.current} / ${run.progress.total}`),
						),
				),
		)
}

/** One debug info export: its instance, how far it is, and once saved a click shows the zip. */
const Export = (h: H, intl: VIntl, task: DebugExport) => {
	const { id, path, instance, state } = task
	const t = intl.formatMessage
	const title = instance?.name ?? t(troubleshootingMessages.exportDebugInfo)
	const progress = state._tag === 'Running' ? state.progress : null
	const stage = t(exportStages[progress?.stage ?? 'preparing'])
	const fraction = exportFractionOf(task)
	const bytes = useFormatBytes(intl)
	const action = (label: string, icon: typeof XIcon, message: typeof Message.Type) =>
		IconButton(h, { label, size: 'xs' }).attr('title', label).on('click', message).children(icon(h))
	const about = [
		instance === null
			? h.div
					.class(
						'flex size-9 shrink-0 items-center justify-center rounded-xl border border-solid border-surface-5 bg-purple/10',
					)
					.children(DownloadIcon(h).class('size-6 text-primary').attr('aria-hidden', 'true'))
			: InstanceIcon(h, {
					key: `icon:${id}`,
					props: {
						instanceId: instance.id,
						name: instance.name,
						iconPath: instance.iconPath,
						size: '36px',
						noShadow: true,
					},
				}),
		h.span
			.class('flex min-w-0 flex-1 flex-col gap-0.5')
			.children(
				h.span.class('truncate text-sm font-semibold leading-5 text-contrast').children(title),
				state._tag === 'Failed' &&
					h.span
						.class('flex min-w-0 items-center gap-1.5 text-xs leading-4 text-secondary')
						.children(
							h.span.class('size-1.5 shrink-0 rounded-full bg-red').attr('aria-hidden', 'true'),
							h.span.class('shrink-0 font-semibold text-contrast').children(t(messages.failed)),
							h.span.class('truncate').attr('title', state.error).children(state.error),
						),
				state._tag === 'Succeeded' &&
					h.span
						.class('flex min-w-0 items-center gap-1 text-xs font-medium leading-4 text-primary')
						.children(
							h.span
								.class('shrink-0')
								.children(
									useRelativeTime(intl, { style: 'narrow', numeric: 'always' })(state.finishedAt),
								),
							h.span.attr('aria-hidden', 'true').children('•'),
							h.span.class('truncate').children(path.split(/[/\\]/).pop() ?? path),
						),
			),
	]
	return h.div
		.key(id)
		.class('card-shadow flex flex-col gap-3 rounded-xl bg-surface-4 p-3')
		.children(
			h.div.class('flex items-center gap-2').children(
				state._tag === 'Succeeded'
					? h.button
							.attrs({ type: 'button', 'aria-label': t(messages.openInFolder, { title }) })
							.class(
								'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent p-0 text-left text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
							)
							.on('click', Message.RevealedExport({ id }))
							.children(about)
					: h.div.class('flex min-w-0 flex-1 items-center gap-2').children(about),
				canCancel(task) &&
					action(t(commonMessages.cancelButton), XIcon, Message.CanceledExport({ id })),
				state._tag === 'Failed' &&
					action(t(messages.dismiss), XIcon, Message.DismissedExport({ id })),
				state._tag === 'Succeeded' &&
					action(t(messages.remove), TrashIcon, Message.DismissedExport({ id })),
			),
			state._tag === 'Running' &&
				h.div.class('flex flex-col gap-2').children(
					ProgressBar(h, {
						key: `progress:${id}`,
						progress: fraction ?? 0,
						waiting: fraction === null,
						gradientBorder: false,
						fullWidth: true,
						label: `${title}: ${stage}`,
						labelClass: 'sr-only',
					}),
					h.div
						.class(
							'flex items-center justify-between gap-2 text-xs font-medium leading-4 text-primary tabular-nums',
						)
						.children(
							h.span.class('truncate').children(stage),
							progress !== null &&
								progress.total !== null &&
								h.span.children(`${bytes(progress.done)} / ${bytes(progress.total)}`),
						),
				),
		)
}
