import { Engine } from '@amberite/client-runtime/engine'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { Log, LogType } from '@amberite/contracts/engine'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { FilterPills } from '@amberite/ui/components/base/FilterPills'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { openTerminal, type TerminalHandle } from '@amberite/ui/composables/terminal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import {
	buildConsoleFilterPredicate,
	colorize,
	ConsoleFilterLevel,
	rewriteTerminal,
} from '@amberite/ui/layouts/shared/console/composables/console-filtering'
import type { LogLine } from '@amberite/ui/layouts/shared/console/types'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ContractIcon from '@modrinth/assets/icons/contract.svg?view'
import ExpandIcon from '@modrinth/assets/icons/expand.svg?view'
import TerminalSquareIcon from '@modrinth/assets/icons/terminal-square.svg?view'
import ShareIcon from '@modrinth/assets/icons/share.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import * as Option from 'effect/Option'
import * as FiberHandle from 'effect/FiberHandle'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { isPlaying } from '../instance.ts'
import { isShownLog, liveLines, textLines } from '../logLines.ts'

const messages = defineMessages({
	search: { id: 'app.instance.logs.search', defaultMessage: 'Search logs' },
	source: { id: 'app.instance.logs.source', defaultMessage: 'Log' },
	liveLog: { id: 'app.instance.logs.live', defaultMessage: 'Live Log' },
	expand: { id: 'app.instance.logs.expand', defaultMessage: 'Expand' },
	share: { id: 'app.instance.logs.share', defaultMessage: 'Share' },
	shared: { id: 'app.instance.logs.shared', defaultMessage: 'Link copied' },
	couldNotShare: {
		id: 'app.instance.logs.share-failed',
		defaultMessage: 'Could not share the log',
	},
	collapse: { id: 'app.instance.logs.collapse', defaultMessage: 'Collapse' },
	all: { id: 'app.instance.logs.filter.all', defaultMessage: 'All' },
	error: { id: 'app.instance.logs.filter.error', defaultMessage: 'Error' },
	warn: { id: 'app.instance.logs.filter.warn', defaultMessage: 'Warn' },
	info: { id: 'app.instance.logs.filter.info', defaultMessage: 'Info' },
	debug: { id: 'app.instance.logs.filter.debug', defaultMessage: 'Debug' },
	trace: { id: 'app.instance.logs.filter.trace', defaultMessage: 'Trace' },
	deleteTitle: { id: 'app.instance.logs.delete.title', defaultMessage: 'Delete log file' },
	deleteDescription: {
		id: 'app.instance.logs.delete.description',
		defaultMessage: 'Deleting this log file cannot be undone. Are you sure you want to continue?',
	},
	emptyLive: {
		id: 'app.instance.logs.empty-live',
		defaultMessage: 'Start the instance to see live logs',
	},
	couldNotRead: { id: 'app.instance.logs.read-failed', defaultMessage: 'Could not read the log' },
})

/** What the console shows: the running game's output, or a saved log. */
const LogSource = Schema.TaggedUnion({
	Live: {},
	File: { logType: LogType, filename: Schema.String },
})
type LogSource = typeof LogSource.Type

const sourceKey = (source: LogSource) =>
	source._tag === 'Live' ? 'live' : `${source.logType}:${source.filename}`

const LogsTag = Query.Tag('playing/InstanceLogs')

/**
 * The instance's saved logs worth showing, newest first, without their output. `running` is in the
 * key so a game starting or stopping reads them again: it writes `latest.log`.
 */
class InstanceLogFiles extends Query.Service<InstanceLogFiles>()('playing/InstanceLogFiles', {
	args: { instanceId: Schema.String, running: Schema.Boolean },
	success: Schema.Array(Log),
	staleTime: 'Infinity',
	tags: [LogsTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.ListInstanceLogs({ instanceId, withoutOutput: true }).pipe(
						Effect.map((logs) => logs.filter(isShownLog)),
						Effect.orDie,
					),
		),
	)
}

class ClearLiveLog extends Command.Service<ClearLiveLog>()('playing/ClearLiveLog', {
	args: { instanceId: Schema.String },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.ClearLiveLog({ instanceId }).pipe(
						Effect.tapError((error) => Effect.logWarning('Could not clear the live log', error)),
						Effect.ignore,
					),
		),
	)
}

class DeleteLog extends Command.Service<DeleteLog>()('playing/DeleteLog', {
	args: { instanceId: Schema.String, logType: LogType, filename: Schema.String },
	error: Schema.String,
	invalidates: () => [LogsTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => (args) =>
				engine.DeleteInstanceLog(args).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

const MclogsCreated = Schema.Struct({ url: Schema.String })

/**
 * Uploads the log to mclo.gs, as Modrinth's App does, and copies the link. Answers the link.
 * mclo.gs hides IP addresses and access tokens in what it shows.
 */
class ShareLog extends Command.Service<ShareLog>()('playing/ShareLog', {
	args: { instanceId: Schema.String, source: LogSource },
	success: Schema.String,
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const http = yield* HttpClient.HttpClient
			return ({ instanceId, source }) =>
				Effect.gen(function* () {
					const content =
						source._tag === 'Live'
							? yield* engine.WatchLiveLog({ instanceId }).pipe(
									Stream.filter((event) => event._tag === 'Buffered'),
									Stream.runHead,
									Effect.map(Option.match({ onNone: () => '', onSome: (event) => event.output })),
								)
							: yield* engine.GetInstanceLogOutput({
									instanceId,
									logType: source.logType,
									filename: source.filename,
								})
					const created = yield* http
						.execute(
							HttpClientRequest.post('https://api.mclo.gs/1/log').pipe(
								HttpClientRequest.bodyUrlParams({ content }),
							),
						)
						.pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(MclogsCreated)))
					yield* Effect.tryPromise({
						try: () => navigator.clipboard.writeText(created.url),
						catch: () => 'The clipboard refused the link',
					}).pipe(Effect.ignore)
					return created.url
				}).pipe(Effect.mapError((error) => error.message))
		}),
	)
}

/** What the log console reports to its component. */
const ConsoleReport = UiSchema.TaggedEnum({
	HasLines: { any: Schema.Boolean, debug: Schema.Boolean, trace: Schema.Boolean },
	FailedRead: { reason: Schema.String },
})
type ConsoleReport = typeof ConsoleReport.Type

const MAX_LINES = 200_000

/**
 * The console: a terminal that shows `source`, filtered by level and with `search` highlighted.
 * A live source follows the game; changing the source loads the other one.
 */
export const ShowLog = Mount.makeStream(
	'ShowInstanceLog',
	{
		args: {
			instanceId: Schema.String,
			source: LogSource,
			search: Schema.String,
			filters: Schema.Array(ConsoleFilterLevel),
		},
	},
	(node: HTMLElement, first, changes) =>
		Stream.callback<ConsoleReport, never, Engine>((queue) =>
			Effect.gen(function* () {
				const engine = yield* Engine
				const report = (event: ConsoleReport) => Queue.offerUnsafe(queue, event)
				const terminal: TerminalHandle = yield* openTerminal(node, () => undefined)
				let args = first
				let lines: Array<LogLine> = []
				const hasLines = () =>
					ConsoleReport.HasLines({
						any: lines.length > 0,
						debug: lines.some((line) => line.level === 'debug'),
						trace: lines.some((line) => line.level === 'trace'),
					})
				const redraw = () =>
					rewriteTerminal(
						terminal.terminal,
						lines,
						buildConsoleFilterPredicate(args.filters),
						args.search || undefined,
					)
				const replace = (next: Array<LogLine>) => {
					lines = next.slice(-MAX_LINES)
					report(hasLines())
					redraw()
				}
				const append = (more: Array<LogLine>) => {
					const before = hasLines()
					lines.push(...more)
					if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES)
					const after = hasLines()
					if (
						after.any !== before.any ||
						after.debug !== before.debug ||
						after.trace !== before.trace
					)
						report(after)
					const shown = buildConsoleFilterPredicate(args.filters)
					for (const line of more)
						if (shown === null || shown(line)) terminal.writeln(colorize(line))
				}
				const load = (source: LogSource) =>
					source._tag === 'Live'
						? engine.WatchLiveLog({ instanceId: args.instanceId }).pipe(
								Stream.tapError((error) => Effect.logWarning('Lost the live log', error)),
								Stream.retry(Schedule.spaced('2 seconds')),
								Stream.runForEach((event) =>
									Effect.sync(() =>
										event._tag === 'Buffered'
											? replace(textLines(event.output))
											: append(liveLines(event)),
									),
								),
								Effect.ignore,
							)
						: engine
								.GetInstanceLogOutput({
									instanceId: args.instanceId,
									logType: source.logType,
									filename: source.filename,
								})
								.pipe(
									Effect.match({
										onSuccess: (output) => replace(textLines(output)),
										onFailure: (error) => {
											replace([])
											report(ConsoleReport.FailedRead({ reason: error.message }))
										},
									}),
								)
				const loading = yield* FiberHandle.make()
				yield* FiberHandle.run(loading, load(args.source))
				yield* Stream.runForEach(changes, (next) =>
					Effect.gen(function* () {
						const previous = args
						args = next
						if (sourceKey(next.source) !== sourceKey(previous.source)) {
							replace([])
							yield* FiberHandle.run(loading, load(next.source))
						} else if (next.search !== previous.search || next.filters !== previous.filters) {
							redraw()
						}
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

const Message = UiSchema.TaggedEnum({
	PickedSource: { key: Schema.String },
	ChangedSearch: { search: Schema.String },
	PickedFilters: { filters: Schema.Array(Schema.String) },
	ClickedClear: {},
	ClickedDelete: {},
	ClickedShare: {},
	SharedLog: { url: Schema.String },
	FailedShare: { reason: Schema.String },
	ConfirmedDelete: {},
	CancelledDelete: {},
	ToggledFullscreen: {},
	DeletedLog: {},
	FailedDelete: { reason: Schema.String },
	Reported: { report: ConsoleReport },
})

const Model = Schema.Struct({
	source: LogSource,
	search: Schema.String,
	filters: Schema.Array(ConsoleFilterLevel),
	hasLines: Schema.Boolean,
	hasDebug: Schema.Boolean,
	hasTrace: Schema.Boolean,
	confirmingDelete: Schema.Boolean,
	fullscreen: Schema.Boolean,
})

const filterLevels = ['error', 'warn', 'info', 'debug', 'trace'] as const

/** The Logs tab: the running game's output and the instance's saved logs and crash reports. */
export const InstanceLogsNoDeps = Html.component({
	name: 'InstanceLogs',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Model,
	message: Message,
	reads: { intl: I18n },
	queries: {
		processes: { query: Processes, args: () => ({}) },
		logs: {
			query: InstanceLogFiles,
			args: ({ props, queries }) =>
				AsyncResult.isSuccess(queries.processes)
					? {
							instanceId: props.instanceId,
							running: isPlaying(queries.processes.value, props.instanceId),
						}
					: undefined,
		},
	},
}).make({
	init: () => ({
		source: LogSource.cases.Live.make({}),
		search: '',
		filters: ['all'],
		hasLines: false,
		hasDebug: false,
		hasTrace: false,
		confirmingDelete: false,
		fullscreen: false,
	}),
	update: {
		PickedSource: ($, { key }) => {
			const log = shownLogs($).find((log) => sourceKey(fileSource(log)) === key)
			return $.evolve({
				source: log === undefined ? LogSource.cases.Live.make({}) : fileSource(log),
			})
		},
		ChangedSearch: ($, { search }) => $.evolve({ search }),
		PickedFilters: ($, { filters }) =>
			$.evolve({
				filters: filters.length === 0 ? ['all'] : filters.filter(Schema.is(ConsoleFilterLevel)),
			}),
		ClickedClear: ($) => $.run(ClearLiveLog.make({ instanceId: $.props.instanceId })),
		ClickedDelete: ($) => $.evolve({ confirmingDelete: true }),
		ClickedShare: ($) =>
			$.run(
				ShareLog.make({ instanceId: $.props.instanceId, source: $.model.source }).pipe(
					Command.match({
						onSuccess: (url) => Message.SharedLog({ url }),
						onFailure: (reason) => Message.FailedShare({ reason }),
					}),
				),
			),
		SharedLog: ($, { url }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.shared),
						text: url,
						type: 'success',
					},
				}),
			),
		FailedShare: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotShare),
						text: reason,
						type: 'error',
					},
				}),
			),
		CancelledDelete: ($) => $.evolve({ confirmingDelete: false }),
		ConfirmedDelete: ($) => {
			const source = $.model.source
			if (source._tag === 'Live') return $.evolve({ confirmingDelete: false })
			return $.evolve({ confirmingDelete: false }).run(
				DeleteLog.make({
					instanceId: $.props.instanceId,
					logType: source.logType,
					filename: source.filename,
				}).pipe(
					Command.match({
						onSuccess: () => Message.DeletedLog(),
						onFailure: (reason) => Message.FailedDelete({ reason }),
					}),
				),
			)
		},
		DeletedLog: ($) => $.evolve({ source: LogSource.cases.Live.make({}) }),
		FailedDelete: ($, { reason }) =>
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
		ToggledFullscreen: ($) => $.evolve({ fullscreen: !$.model.fullscreen }),
		Reported: ($, { report }) =>
			ConsoleReport.match(report, {
				HasLines: ({ any, debug, trace }) =>
					$.evolve({ hasLines: any, hasDebug: debug, hasTrace: trace }),
				FailedRead: ({ reason }) =>
					$.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.couldNotRead),
								text: reason,
								type: 'error',
							},
						}),
					),
			}),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const running =
			AsyncResult.isSuccess(h.queries.processes) &&
			isPlaying(h.queries.processes.value, h.props.instanceId)
		const logs = AsyncResult.isSuccess(h.queries.logs) ? h.queries.logs.value : []
		// While the game runs, its latest log is the live one.
		const listed = running ? logs.filter((log) => log.filename !== 'latest.log') : logs
		const live = model.source._tag === 'Live'
		const sourceOptions = [
			{ value: 'live', label: intl.formatMessage(messages.liveLog) },
			...listed.map((log) => ({ value: sourceKey(fileSource(log)), label: log.filename })),
		]
		const quiet = (button: ReturnType<typeof Button<typeof Message.Type>>) =>
			button.class('!text-sm !font-medium')
		return h.div
			.class(
				'flex h-full min-h-0 flex-1 flex-col gap-2',
				model.fullscreen && 'fixed inset-0 z-[15] bg-surface-1 p-6 py-8 pt-12',
			)
			.children(
				h.div.class('flex shrink-0 flex-col gap-2').children(
					h.div.class('flex items-center gap-2').children(
						Input(h, {
							key: 'search',
							value: model.search,
							icon: SearchIcon,
							size: 'medium',
							placeholder: intl.formatMessage(messages.search),
							wrapperClass: 'flex-1',
							clearable: true,
							onInput: (value) => Message.ChangedSearch({ search: String(value ?? '') }),
							onClear: Message.ChangedSearch({ search: '' }),
						}),
						Combobox(h, {
							key: 'source',
							label: intl.formatMessage(messages.source),
							value: sourceKey(model.source),
							options: sourceOptions,
							onSelect: (key) => Message.PickedSource({ key }),
							size: 'lg',
							class: 'w-[220px]',
						}),
					),
					h.div.class('flex items-center justify-between').children(
						FilterPills(h, {
							value: model.filters.filter((level) => level !== 'all'),
							options: filterLevels
								.filter(
									(level) =>
										(level !== 'debug' || model.hasDebug) && (level !== 'trace' || model.hasTrace),
								)
								.map((level) => ({
									id: level,
									label: intl.formatMessage(messages[level]),
								})),
							all: intl.formatMessage(messages.all),
							onInput: (filters) => Message.PickedFilters({ filters }),
						}),
						h.div.class('flex items-center gap-1').children(
							live &&
								model.hasLines &&
								quiet(Button(h, { type: 'quiet' }))
									.on('click', Message.ClickedClear())
									.children(XIcon(h), intl.formatMessage(commonMessages.clearButton)),
							!live &&
								(model.source._tag === 'File' && running && model.source.filename === 'latest.log'
									? Tooltip(h, {
											key: 'delete',
											text: 'Cannot delete latest.log while the instance is running',
											trigger: quiet(
												Button(h, { type: 'quiet', color: 'red', disabled: true }),
											).children(TrashIcon(h), intl.formatMessage(commonMessages.deleteLabel)),
										})
									: quiet(Button(h, { type: 'quiet', color: 'red', interaction: 'filled' }))
											.on('click', Message.ClickedDelete())
											.children(TrashIcon(h), intl.formatMessage(commonMessages.deleteLabel))),
							model.hasLines &&
								quiet(Button(h, { type: 'quiet', disabled: h.isRunning(ShareLog) }))
									.on('click', Message.ClickedShare())
									.children(ShareIcon(h), intl.formatMessage(messages.share)),
							quiet(Button(h, { type: 'quiet' }))
								.on('click', Message.ToggledFullscreen())
								.children(
									model.fullscreen ? ContractIcon(h) : ExpandIcon(h),
									intl.formatMessage(model.fullscreen ? messages.collapse : messages.expand),
								),
						),
					),
				),
				h.div
					.class(
						'flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden rounded-xl border border-solid border-(--color-divider-dark) bg-surface-2 shadow-[inset_0_2px_6px_rgba(0,0,0,0.12)]',
					)
					.children(
						h.div.class('relative mb-2 mt-1 min-h-0 flex-1 overflow-hidden').children(
							h.div.class('absolute inset-0').onMount(
								ShowLog({
									instanceId: h.props.instanceId,
									source: model.source,
									search: model.search,
									filters: model.filters,
								}).pipe(Mount.map((report) => Message.Reported({ report }))),
							),
							live &&
								!model.hasLines &&
								h.div
									.class(
										'pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 text-secondary',
									)
									.children(
										TerminalSquareIcon(h).class('size-12').attr('aria-hidden', 'true'),
										h.span.class('font-medium').children(intl.formatMessage(messages.emptyLive)),
									),
						),
					),
				ConfirmModal(h, {
					key: 'delete',
					props: {
						open: model.confirmingDelete,
						title: intl.formatMessage(messages.deleteTitle),
						description: intl.formatMessage(messages.deleteDescription),
						proceedLabel: intl.formatMessage(commonMessages.deleteLabel),
						danger: true,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedDelete(),
						Hide: () => Message.CancelledDelete(),
						AfterHide: () => undefined,
					},
				}),
			)
	},
})

const fileSource = (log: Log): LogSource =>
	LogSource.cases.File.make({ logType: log.logType, filename: log.filename })

const shownLogs = ($: {
	readonly queries: { readonly logs: AsyncResult.AsyncResult<ReadonlyArray<Log>> }
}) => (AsyncResult.isSuccess($.queries.logs) ? $.queries.logs.value : [])

export const InstanceLogs = InstanceLogsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			Processes.layer,
			InstanceLogFiles.layer,
			ClearLiveLog.layer,
			DeleteLog.layer,
			ShareLog.layer,
		),
	),
)
