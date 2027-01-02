import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { engineAt, feedKeys, Where } from '@amberite/client-runtime/instances'
import { Processes } from '@amberite/client-runtime/queries/playing/Processes'
import { ServerPower } from '@amberite/contracts/core'
import { Log, LogType } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { ProblemsAdmonition } from '@amberite/ui/components/base/ProblemsAdmonition'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { DropdownFilterBar } from '@amberite/ui/components/base/DropdownFilterBar'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { ShareModal } from '@amberite/ui/components/modal/ShareModal'
import { openTerminal, type TerminalHandle } from '@amberite/ui/composables/terminal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import {
	buildConsoleFilterPredicate,
	colorize,
	ConsoleFilterLevel,
	getHighlightVersion,
	highlightAppendedRange,
	rewriteTerminal,
} from '@amberite/ui/layouts/shared/console/composables/console-filtering'
import type { LogLine } from '@amberite/ui/layouts/shared/console/types'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ContractIcon from '@modrinth/assets/icons/contract.svg?view'
import ExpandIcon from '@modrinth/assets/icons/expand.svg?view'
import ShareIcon from '@modrinth/assets/icons/share.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import * as FiberHandle from 'effect/FiberHandle'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, Query, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { CommandInput } from '../../servers/components/CommandInput.ts'
import { isOff } from '../../servers/servers.ts'
import { engines, onEngine } from '../../content/engineCall.ts'
import { offlineChanges } from '../../shell/offline.ts'
import { createPaste } from '../../troubleshooting/paste.ts'
import { isPlaying } from '../instance.ts'
import { isShownLog, liveLines, textLines } from '../logLines.ts'

const messages = defineMessages({
	search: { id: 'app.instance.logs.search', defaultMessage: 'Search logs' },
	source: { id: 'app.instance.logs.source', defaultMessage: 'Log' },
	liveLog: { id: 'app.instance.logs.live', defaultMessage: 'Live Log' },
	expand: { id: 'app.instance.logs.expand', defaultMessage: 'Expand' },
	share: { id: 'app.instance.logs.share', defaultMessage: 'Share' },
	shareTitle: { id: 'app.instance.logs.share-title', defaultMessage: 'Share Logs' },
	shareFailed: { id: 'app.instance.logs.share-failed', defaultMessage: 'Failed to share logs' },
	collapse: { id: 'app.instance.logs.collapse', defaultMessage: 'Collapse' },
	levels: { id: 'app.instance.logs.filter.label', defaultMessage: 'Log levels' },
	error: { id: 'app.instance.logs.filter.error', defaultMessage: 'Error' },
	warn: { id: 'app.instance.logs.filter.warn', defaultMessage: 'Warn' },
	info: { id: 'app.instance.logs.filter.info', defaultMessage: 'Info' },
	debug: { id: 'app.instance.logs.filter.debug', defaultMessage: 'Debug' },
	trace: { id: 'app.instance.logs.filter.trace', defaultMessage: 'Trace' },
	deleteTitle: { id: 'app.instance.logs.delete.title', defaultMessage: 'Delete log file' },
	deleteWarning: {
		id: 'app.instance.logs.delete.warning',
		defaultMessage: 'This is irreversible',
	},
	deleteFailed: {
		id: 'app.instance.logs.delete-failed',
		defaultMessage: 'Failed to delete log file',
	},
	deleteDescription: {
		id: 'app.instance.logs.delete.description',
		defaultMessage: 'Deleting this log file cannot be undone. Are you sure you want to continue?',
	},
	scrollToBottom: { id: 'ui.terminal.scroll-to-bottom', defaultMessage: 'Scroll to bottom' },
	problems: {
		id: 'app.instance.logs.problems-detected',
		defaultMessage: '{count, plural, one {# problem} other {# problems}} detected',
	},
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
	args: { where: Where, instanceId: Schema.String, running: Schema.Boolean },
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Schema.Array(Log),
	error: Schema.String,
	staleTime: 'Infinity',
	tags: [LogsTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId }) =>
					onEngine(where, (engine) =>
						engine.ListInstanceLogs({ instanceId, withoutOutput: true }),
					).pipe(
						Effect.map((logs) => logs.filter(isShownLog)),
						Effect.mapError((error) => error.message),
						Effect.provideContext(context),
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
	args: {
		where: Where,
		instanceId: Schema.String,
		logType: LogType,
		filename: Schema.String,
	},
	error: Schema.String,
	invalidates: () => [LogsTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, ...log }) =>
					onEngine(where, (engine) => engine.DeleteInstanceLog(log)).pipe(
						Effect.mapError((error) => error.message),
						Effect.provideContext(context),
					),
		),
	)
}

/** Uploads the lines to mclo.gs, which hides IP addresses and access tokens. Answers the link. */
class ShareLog extends Command.Service<ShareLog>()('playing/ShareLog', {
	args: { content: Schema.String },
	success: Schema.String,
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			HttpClient.HttpClient,
			(http) =>
				({ content }) =>
					createPaste(content).pipe(
						Effect.provideService(HttpClient.HttpClient, http),
						Effect.mapError((error) => error.message),
					),
		),
	)
}

const Problem = Schema.Struct({ message: Schema.String, solutions: Schema.Array(Schema.String) })

const Insights = Schema.Struct({
	analysis: Schema.Struct({
		problems: Schema.Array(
			Schema.Struct({
				message: Schema.String,
				solutions: Schema.Array(Schema.Struct({ message: Schema.String })),
			}),
		),
	}),
})

/**
 * Asks mclo.gs what went wrong in the game's last output, the live log, as Modrinth does. Answers
 * nothing when the live log is empty or mclo.gs cannot be asked.
 */
export class AnalyseLog extends Command.Service<AnalyseLog>()('playing/AnalyseLog', {
	args: { instanceId: Schema.String },
	success: Schema.Array(Problem),
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const http = yield* HttpClient.HttpClient
			return ({ instanceId }: { readonly instanceId: string }) =>
				Effect.gen(function* () {
					const first = yield* Stream.runHead(engine.WatchLiveLog({ instanceId }))
					const lines =
						first._tag === 'Some' && first.value._tag === 'Buffered'
							? textLines(first.value.output)
							: []
					if (lines.length === 0) return []
					const insights = yield* http
						.execute(
							HttpClientRequest.post('https://api.mclo.gs/1/analyse').pipe(
								HttpClientRequest.bodyUrlParams({
									content: lines.map(({ text }) => text).join('\n'),
								}),
							),
						)
						.pipe(
							Effect.flatMap(HttpClientResponse.schemaBodyJson(Insights)),
							// mclo.gs refuses a browser request that carries the tracing headers.
							Effect.provideService(HttpClient.TracerPropagationEnabled, false),
						)
					return insights.analysis.problems.map(({ message, solutions }) => ({
						message,
						solutions: solutions.map((solution) => solution.message),
					}))
				}).pipe(
					Effect.tapError((error) => Effect.logWarning('Could not analyse the log', error)),
					Effect.orElseSucceed(() => []),
				)
		}),
	)
}

/** A server whose console is shown together with others'. */
const MixedServer = Schema.Struct({
	coreId: Schema.String,
	serverId: Schema.String,
	name: Schema.String,
})

/** What the log console reports to its component. */
const ConsoleReport = UiSchema.TaggedEnum({
	HasLines: { any: Schema.Boolean, debug: Schema.Boolean, trace: Schema.Boolean },
	FailedRead: { reason: Schema.String },
	/** The lines shown, as `shares` asked. */
	Collected: { content: Schema.String },
	/** Whether the view follows the output. */
	Followed: { atBottom: Schema.Boolean },
})
type ConsoleReport = typeof ConsoleReport.Type

const MAX_LINES = 200_000

const isShownLine = (filters: ReadonlyArray<ConsoleFilterLevel>, search: string) => {
	const ofLevel = buildConsoleFilterPredicate(filters)
	const query = search.trim().toLowerCase()
	return (line: LogLine) =>
		(ofLevel === null || ofLevel(line)) && line.text.toLowerCase().includes(query)
}

/**
 * The console: a terminal that shows the lines of `source` that pass `filters` and match `search`.
 * A live source follows the game; changing the source loads the other one.
 */
export const ShowLog = Mount.makeStream(
	'ShowInstanceLog',
	{
		args: {
			where: Where,
			instanceId: Schema.String,
			/** Shows these servers' consoles as one in place of `instanceId`'s. */
			mixed: Schema.optional(Schema.Array(MixedServer)),
			source: LogSource,
			search: Schema.String,
			filters: Schema.Array(ConsoleFilterLevel),
			/** One more empties what is shown. */
			clears: Schema.Number,
			/** One more goes to the newest line. */
			scrolls: Schema.Number,
			/** One more reports the lines shown. */
			shares: Schema.Number,
		},
	},
	(node: HTMLElement, first, changes) =>
		Stream.callback<ConsoleReport, never, Engine | Cores>((queue) =>
			Effect.gen(function* () {
				const engine = yield* engineAt(first.where)
				const cores = yield* Cores
				const report = (event: ConsoleReport) => Queue.offerUnsafe(queue, event)
				const terminal: TerminalHandle = yield* openTerminal(node, (event) => {
					if (event._tag === 'ChangedAtBottom')
						report(ConsoleReport.Followed({ atBottom: event.atBottom }))
				})
				let args = first
				let lines: Array<LogLine> = []
				const hasLines = () =>
					ConsoleReport.HasLines({
						any: lines.length > 0,
						debug: lines.some((line) => line.level === 'debug'),
						trace: lines.some((line) => line.level === 'trace'),
					})
				let written = false
				const shownOf = (some: ReadonlyArray<LogLine>) =>
					some.filter(isShownLine(args.filters, args.search))
				const redraw = () => {
					const shown = shownOf(lines)
					written = shown.length > 0
					rewriteTerminal(terminal.terminal, shown, null, args.search)
				}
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
					const shown = shownOf(more)
					if (shown.length === 0) return
					const { terminal: xterm } = terminal
					const buffer = xterm.buffer.active
					const from = buffer.baseY + buffer.cursorY
					const version = getHighlightVersion(xterm)
					const text = shown.map((line) => colorize(line)).join('\r\n')
					xterm.write(written ? `\r\n${text}` : text, () =>
						highlightAppendedRange(xterm, from, version),
					)
					written = true
				}
				let seen = -1
				const watchCore = (coreId: string) =>
					Stream.unwrap(
						Effect.map(cores.client(coreId), (core) =>
							core.WatchConsole({ serverId: args.instanceId }),
						),
					).pipe(
						Stream.tapError((error) => Effect.logWarning('Lost the console', error)),
						Stream.retry(Schedule.spaced('2 seconds')),
						// A Core replays its last lines on each new watch.
						Stream.filter((line) => line.seq > seen),
						Stream.runForEachArray((more) =>
							Effect.sync(() => {
								seen = more[more.length - 1]?.seq ?? seen
								append(more.flatMap((line) => textLines(line.text)))
							}),
						),
						Effect.ignore,
					)
				const watchMixed = (servers: ReadonlyArray<typeof MixedServer.Type>) => {
					const width = Math.max(...servers.map(({ name }) => name.length))
					// A line without a time of its own, as in a stack trace, stays below the one before it.
					const clocks = new Map<string, string>()
					return Stream.mergeAll(
						servers.map(({ coreId, serverId, name }) => {
							let seen = -1
							return Stream.unwrap(
								Effect.map(cores.client(coreId), (core) => core.WatchConsole({ serverId })),
							).pipe(
								Stream.retry(Schedule.spaced('2 seconds')),
								Stream.filter((line) => line.seq > seen),
								Stream.map(({ seq, text }) => {
									seen = seq
									const clock = /^\[(\d\d:\d\d:\d\d)/.exec(text)?.[1] ?? clocks.get(serverId) ?? ''
									clocks.set(serverId, clock)
									const lines = textLines(text).map((line) => ({
										...line,
										text: `${name.padEnd(width)}  ${line.text}`,
									}))
									return { clock, lines }
								}),
							)
						}),
						{ concurrency: 'unbounded' },
					).pipe(
						// Each Core replays its last lines at once, which this puts in order between servers.
						Stream.groupedWithin(MAX_LINES, '250 millis'),
						Stream.runForEach((more) =>
							Effect.sync(() =>
								append(
									more
										.toSorted((a, b) => (a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : 0))
										.flatMap(({ lines }) => lines),
								),
							),
						),
						Effect.ignore,
					)
				}
				const load = (source: LogSource) =>
					args.mixed !== undefined
						? watchMixed(args.mixed)
						: source._tag === 'Live' && args.where._tag === 'Core'
							? watchCore(args.where.coreId)
							: source._tag === 'Live'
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
				const searching = yield* FiberHandle.make()
				yield* FiberHandle.run(loading, load(args.source))
				yield* Stream.runForEach(changes, (next) =>
					Effect.gen(function* () {
						const previous = args
						args = next
						if (sourceKey(next.source) !== sourceKey(previous.source)) {
							replace([])
							seen = -1
							yield* FiberHandle.run(loading, load(next.source))
						} else if (next.clears !== previous.clears) {
							replace([])
						} else if (next.scrolls !== previous.scrolls) {
							terminal.scrollToBottom()
						} else if (next.shares !== previous.shares) {
							report(
								ConsoleReport.Collected({
									content: shownOf(lines)
										.map(({ text }) => text)
										.join('\n'),
								}),
							)
						} else if (next.filters !== previous.filters) {
							redraw()
						} else if (next.search !== previous.search) {
							yield* FiberHandle.run(
								searching,
								Effect.sync(redraw).pipe(Effect.delay('200 millis')),
							)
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
	ClosedShare: {},
	/** The game or the server runs, so its `latest.log` is the live log. */
	StartedRunning: {},
	/** The game is not running: on opening the tab, and when it ends. */
	StoppedRunning: {},
	AnalysedLog: { problems: Schema.Array(Problem) },
	ToggledProblems: {},
	DismissedProblems: {},
	ChangedOffline: { offline: Schema.Boolean },
	ToggledFullscreen: {},
	ClickedScroll: {},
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
	sharing: Schema.Boolean,
	/** The shared log's link, kept while its window closes. */
	sharedUrl: Schema.String,
	fullscreen: Schema.Boolean,
	atBottom: Schema.Boolean,
	/** What mclo.gs found wrong in the game's last output, until dismissed. */
	problems: Schema.Array(Problem),
	problemsOpen: Schema.Boolean,
	offline: Schema.Boolean,
	clears: Schema.Number,
	scrolls: Schema.Number,
	shares: Schema.Number,
})

const FILTER = 'level'
const UNFILTERED: Pick<typeof Model.Type, 'search' | 'filters'> = { search: '', filters: ['all'] }
const filterLevels = ['error', 'warn', 'info', 'debug', 'trace'] as const

interface ServerConsole {
	readonly coreId: string
	readonly power: ServerPower
	readonly connected: boolean
}

/** Whether it shows an instance of this computer. */
const isLocal = ({ server, mixed }: { readonly server?: unknown; readonly mixed?: unknown }) =>
	server === undefined && mixed === undefined

const isRunning = ({ power, connected }: ServerConsole) => connected && power === 'running'

const whereOf = (server: { readonly coreId: string } | undefined): Where =>
	server === undefined ? { _tag: 'Local' } : { _tag: 'Core', coreId: server.coreId, name: '' }

/**
 * The running game's output and the instance's saved logs and crash reports: an instance's Logs
 * tab, and with `server` the console of a server on a Core, which also takes commands. With `mixed`
 * it is the consoles of several servers as one, each line under its server's name.
 */
export const InstanceLogsNoDeps = Html.component({
	name: 'InstanceLogs',
	props: Schema.Struct({
		instanceId: Schema.String,
		server: Schema.optional(
			Schema.Struct({
				coreId: Schema.String,
				power: ServerPower,
				/** Its Core can be reached. */
				connected: Schema.Boolean,
			}),
		),
		mixed: Schema.optional(Schema.Array(MixedServer)),
	}),
	model: Model,
	message: Message,
	reads: { intl: I18n },
	queries: {
		processes: {
			query: Processes,
			args: ({ props }) => (isLocal(props) ? {} : undefined),
		},
		logs: {
			query: InstanceLogFiles,
			args: ({ props: { instanceId, server, mixed }, queries }) =>
				mixed !== undefined
					? undefined
					: server !== undefined
						? { where: whereOf(server), instanceId, running: isRunning(server) }
						: AsyncResult.isSuccess(queries.processes)
							? {
									where: whereOf(server),
									instanceId,
									running: isPlaying(queries.processes.value, instanceId),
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
		sharing: false,
		sharedUrl: '',
		fullscreen: false,
		atBottom: true,
		problems: [],
		problemsOpen: false,
		offline: false,
		clears: 0,
		scrolls: 0,
		shares: 0,
	}),
	subscriptions: ({ props, model, queries }) => [
		Subscription.make(
			'running',
			props.server !== undefined
				? isRunning(props.server)
				: AsyncResult.isSuccess(queries.processes)
					? isPlaying(queries.processes.value, props.instanceId)
					: null,
			(running) =>
				running === null
					? Stream.empty
					: Stream.make(running ? Message.StartedRunning() : Message.StoppedRunning()),
		),
		isLocal(props) &&
			Subscription.make('network', null, () =>
				offlineChanges((offline) => Message.ChangedOffline({ offline })),
			),
		model.fullscreen &&
			HtmlSubscription.onDocument('keydown', ({ key, modal }) =>
				key === 'Escape' && !modal ? Message.ToggledFullscreen() : undefined,
			),
	],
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
		// A Core keeps the log it shows, so its console is only emptied here.
		ClickedClear: ($) =>
			isLocal($.props)
				? $.run(ClearLiveLog.make({ instanceId: $.props.instanceId }))
				: $.evolve({ clears: $.model.clears + 1 }),
		ClickedScroll: ($) => $.evolve({ scrolls: $.model.scrolls + 1 }),
		ClickedDelete: ($) => $.evolve({ confirmingDelete: true }),
		ClickedShare: ($) => $.evolve({ shares: $.model.shares + 1 }),
		SharedLog: ($, { url }) => $.evolve({ sharing: true, sharedUrl: url }),
		ClosedShare: ($) => $.evolve({ sharing: false }),
		StartedRunning: ($) =>
			$.props.server === undefined ||
			($.model.source._tag === 'File' && $.model.source.filename === 'latest.log')
				? $.evolve({ source: LogSource.cases.Live.make({}) })
				: $.model,
		// Modrinth sends the live log to mclo.gs only here, and only for an instance.
		StoppedRunning: ($) =>
			$.props.server === undefined
				? $.run(
						AnalyseLog.make({ instanceId: $.props.instanceId }).pipe(
							Command.map((problems) => Message.AnalysedLog({ problems })),
						),
					)
				: $.model,
		AnalysedLog: ($, { problems }) => (problems.length > 0 ? $.evolve({ problems }) : $.model),
		ToggledProblems: ($) => $.evolve({ problemsOpen: !$.model.problemsOpen }),
		DismissedProblems: ($) => $.evolve({ problems: [], problemsOpen: false }),
		ChangedOffline: ($, { offline }) => $.evolve({ offline }),
		FailedShare: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.shareFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		CancelledDelete: ($) => $.evolve({ confirmingDelete: false }),
		ConfirmedDelete: ($) => {
			const source = $.model.source
			if (source._tag === 'Live') return $.evolve({ confirmingDelete: false })
			return $.run(
				DeleteLog.make({
					where: whereOf($.props.server),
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
		DeletedLog: ($) => $.evolve({ confirmingDelete: false, source: LogSource.cases.Live.make({}) }),
		FailedDelete: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.deleteFailed),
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
				Followed: ({ atBottom }) => $.evolve({ atBottom }),
				Collected: ({ content }) =>
					$.run(
						ShareLog.make({ content }).pipe(
							Command.match({
								onSuccess: (url) => Message.SharedLog({ url }),
								onFailure: (reason) => Message.FailedShare({ reason }),
							}),
						),
					),
				FailedRead: ({ reason }) =>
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
			}),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { server, mixed, instanceId } = h.props
		const { processes } = h.queries
		const running =
			server !== undefined
				? isRunning(server)
				: AsyncResult.isSuccess(processes) && isPlaying(processes.value, instanceId)
		const logs = AsyncResult.isSuccess(h.queries.logs) ? h.queries.logs.value : []
		// While the game runs, its latest log is the live one.
		const listed = running ? logs.filter((log) => log.filename !== 'latest.log') : logs
		const live = model.source._tag === 'Live'
		const sourceOptions = [
			{ value: 'live', label: intl.formatMessage(messages.liveLog) },
			...listed.map((log) => ({ value: sourceKey(fileSource(log)), label: log.filename })),
		]
		// A server that crashed, or a game that ended, leaves output to read.
		const idle =
			live &&
			(mixed !== undefined
				? !model.hasLines
				: server !== undefined
					? isOff(server.power) && (server.power !== 'crashed' || !model.hasLines)
					: AsyncResult.isSuccess(processes) && !running && !model.hasLines)
		// The search and filters cannot be cleared while greyed, so they hide nothing then.
		const { search, filters } = idle ? UNFILTERED : model
		const greyed = idle && 'opacity-50'
		const inert = idle ? '' : undefined
		const disconnected = server?.connected === false
		const sharing = h.isRunning(ShareLog)
		return h.div
			.class(
				'flex flex-1 flex-col gap-2',
				model.fullscreen ? 'h-full min-h-0' : 'min-h-min',
				model.fullscreen && 'fixed inset-0 z-[15] bg-surface-1 p-6 py-8 pt-12',
			)
			.attr('data-console-fullscreen', model.fullscreen ? '' : undefined)
			.children(
				model.fullscreen &&
					h.div
						.key('drag')
						.attr('data-tauri-drag-region', '')
						.class('absolute inset-x-0 top-0 h-12'),
				model.problems.length > 0 &&
					!model.fullscreen &&
					h.div
						.key('problems')
						.class('mb-2 shrink-0')
						.children(
							ProblemsAdmonition(h, {
								header: intl.formatMessage(messages.problems, { count: model.problems.length }),
								items: model.problems.map(({ message, solutions }) => ({
									title: message,
									descriptions: solutions,
								})),
								expanded: model.problemsOpen,
								onToggle: Message.ToggledProblems(),
								onDismiss: Message.DismissedProblems(),
							}),
						),
				h.div.class('flex shrink-0 flex-col gap-2').children(
					h.div.class('flex items-center gap-2').children(
						h.div
							.class('flex flex-1', greyed)
							.attr('inert', inert)
							.children(
								Input(h, {
									key: 'search',
									value: search,
									icon: SearchIcon,
									size: 'medium',
									placeholder: intl.formatMessage(messages.search),
									wrapperClass: 'flex-1',
									clearable: true,
									onInput: (value) => Message.ChangedSearch({ search: String(value ?? '') }),
									onClear: Message.ChangedSearch({ search: '' }),
								}),
							),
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
						h.div
							.class('flex min-w-0', greyed)
							.attr('inert', inert)
							.children(
								DropdownFilterBar(h, {
									key: 'levels',
									props: {
										label: intl.formatMessage(messages.levels),
										categories: [],
										value: { [FILTER]: filters.filter((level) => level !== 'all') },
										quickFilters: filterLevels
											.filter(
												(level) =>
													(level !== 'debug' || model.hasDebug) &&
													(level !== 'trace' || model.hasTrace),
											)
											.map((level) => ({
												key: FILTER,
												value: level,
												label: intl.formatMessage(messages[level]),
											})),
										compact: true,
										showIcon: false,
										showClear: false,
									},
									onEmit: {
										Changed: ({ values }) => Message.PickedFilters({ filters: values }),
										ClearedAll: () => undefined,
										Toggled: () => undefined,
										Hovered: () => undefined,
									},
								}),
							),
						h.div.class('flex items-center gap-2').children(
							h.div
								.class('flex items-center gap-2', greyed)
								.attr('inert', inert)
								.children(
									live &&
										model.hasLines &&
										Button(h, { type: 'quiet', size: 'lg' })
											.on('click', Message.ClickedClear())
											.children(
												XIcon(h).attr('aria-hidden', 'true'),
												intl.formatMessage(commonMessages.clearButton),
											),
									!live &&
										Button(h, { type: 'quiet', size: 'lg', color: 'red', interaction: 'filled' })
											.on('click', Message.ClickedDelete())
											.children(
												TrashIcon(h).attr('aria-hidden', 'true'),
												intl.formatMessage(commonMessages.deleteLabel),
											),
									model.hasLines &&
										Button(h, {
											type: 'quiet',
											size: 'lg',
											disabled: disconnected || (server === undefined && model.offline) || sharing,
										})
											.on('click', Message.ClickedShare())
											.children(
												(server === undefined && sharing ? SpinnerIcon : ShareIcon)(h).attr(
													'aria-hidden',
													'true',
												),
												intl.formatMessage(messages.share),
											),
								),
							// Once expanded there is always a way back.
							Button(h, { type: 'quiet', size: 'lg', disabled: idle && !model.fullscreen })
								.on('click', Message.ToggledFullscreen())
								.children(
									(model.fullscreen ? ContractIcon : ExpandIcon)(h).attr('aria-hidden', 'true'),
									intl.formatMessage(model.fullscreen ? messages.collapse : messages.expand),
								),
						),
					),
				),
				h.div
					.class(
						model.fullscreen ? 'h-full min-h-0' : 'min-h-min',
						'card-surface flex w-full flex-1 flex-col overflow-hidden rounded-xl bg-surface-2',
						greyed,
					)
					.children(
						h.div
							.class(
								'relative mb-2 mt-1 flex-1 overflow-hidden',
								model.fullscreen ? 'min-h-0' : isLocal(h.props) ? 'min-h-[550px]' : 'min-h-[28rem]',
							)
							.children(
								h.div.class('absolute inset-0').onMount(
									ShowLog({
										where: whereOf(server),
										instanceId,
										...(mixed === undefined ? {} : { mixed }),
										source: model.source,
										search,
										filters,
										clears: model.clears,
										scrolls: model.scrolls,
										shares: model.shares,
									}).pipe(Mount.map((report) => Message.Reported({ report }))),
								),
								disconnected &&
									h.div
										.key('disconnected')
										.attr('aria-hidden', 'true')
										.class('pointer-events-none absolute inset-0 z-20 bg-surface-3'),
								!model.atBottom &&
									h.div.class('absolute bottom-4 right-4 z-10').children(
										IconButton(h, {
											size: 'xl',
											label: intl.formatMessage(messages.scrollToBottom),
										})
											.class('!shadow-2xl')
											.on('click', Message.ClickedScroll())
											.children(ChevronDownIcon(h).attr('aria-hidden', 'true')),
									),
							),
						server !== undefined &&
							live &&
							CommandInput(h, {
								key: 'command',
								props: {
									coreId: server.coreId,
									serverId: instanceId,
									running,
								},
							}),
					),
				ShareModal(h, {
					key: 'share',
					props: {
						open: model.sharing,
						header: intl.formatMessage(messages.shareTitle),
						url: model.sharedUrl,
					},
					onEmit: { Hide: () => Message.ClosedShare() },
				}),
				NewModal(h, {
					key: 'delete',
					props: {
						open: model.confirmingDelete,
						header: intl.formatMessage(messages.deleteTitle),
						fade: 'danger',
						maxWidth: '500px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.CancelledDelete(), AfterHide: () => undefined },
					slots: {
						body: Admonition(h, {
							type: 'critical',
							header: intl.formatMessage(messages.deleteWarning),
							body: intl.formatMessage(messages.deleteDescription),
						}).class('shadow-none'),
						actions: h.div.class('flex justify-end gap-2').children(
							Button(h)
								.on('click', Message.CancelledDelete())
								.children(
									XIcon(h).attr('aria-hidden', 'true'),
									intl.formatMessage(commonMessages.cancelButton),
								),
							Button(h, { type: 'colored', color: 'red', disabled: h.isRunning(DeleteLog) })
								.on('click', Message.ConfirmedDelete())
								.children(
									TrashIcon(h).attr('aria-hidden', 'true'),
									intl.formatMessage(commonMessages.deleteLabel),
								),
						),
					},
				}),
			)
	},
})

const fileSource = (log: Log): LogSource =>
	LogSource.cases.File.make({ logType: log.logType, filename: log.filename })

const shownLogs = ($: {
	readonly queries: { readonly logs: AsyncResult.AsyncResult<ReadonlyArray<Log>, unknown> }
}) => (AsyncResult.isSuccess($.queries.logs) ? $.queries.logs.value : [])

export const InstanceLogs = InstanceLogsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			Processes.layer,
			InstanceLogFiles.layer,
			ClearLiveLog.layer,
			DeleteLog.layer,
			ShareLog.layer,
			AnalyseLog.layer,
		),
	),
)
