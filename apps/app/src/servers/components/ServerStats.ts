import { Server, ServerPower } from '@amberite/contracts/core'
import { ServerStatCard } from '@amberite/ui/components/servers/ServerStatCard'
import { ServerStatsSparkline } from '@amberite/ui/components/servers/ServerStatsSparkline'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { I18n } from '@amberite/ui/providers/i18n'
import CpuIcon from '@modrinth/assets/icons/cpu.svg?view'
import DatabaseIcon from '@modrinth/assets/icons/database.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { DEFAULT_PREFERENCES, ServerPreferences } from '../preferences.ts'
import { isOff } from '../servers.ts'
import { MeasureStorage, ServerStorage } from '../storage.ts'

const messages = defineMessages({
	cpu: { id: 'servers.stats.cpu', defaultMessage: 'CPU' },
	memory: { id: 'servers.stats.memory', defaultMessage: 'Memory' },
	storage: { id: 'servers.stats.storage', defaultMessage: 'Storage' },
})

const Message = UiSchema.TaggedEnum({ Sampled: {} })

const GRAPH_SIZE = 10
/** Above 100, so the line at full use is not cut off. */
const GRAPH_MAX = 104
const WARNING_PERCENT = 90

const usage = (server: Server) => ({
	cpu: server.cpuPercent ?? 0,
	memory: ((server.memoryUsedMb ?? 0) / Math.max(server.memoryMb, 1)) * 100,
})

const keep = (graph: ReadonlyArray<number>, value: number) => [
	...graph.slice(1),
	Math.min(value, 100),
]

const Graph = Schema.Array(Schema.Number)
const EMPTY = Array.from({ length: GRAPH_SIZE }, () => 0)

/** What a server uses now, over a graph of its last samples while this is open. */
export const ServerStats = Html.component({
	name: 'ServerStats',
	props: Schema.Struct({ coreId: Schema.String, server: Server }),
	model: Schema.Struct({
		cpu: Graph,
		memory: Graph,
		/** What the server did at the last sample. */
		power: ServerPower,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		preferences: {
			query: ServerPreferences,
			args: ({ props }) => ({ serverId: props.server.serverId }),
		},
		storage: {
			query: ServerStorage,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
	},
})
	.make({
		init: ({ props }) => {
			const { cpu, memory } = usage(props.server)
			return { cpu: keep(EMPTY, cpu), memory: keep(EMPTY, memory), power: props.server.power }
		},
		update: {
			Sampled: ($) => {
				const { server, coreId } = $.props
				const { power } = server
				const { cpu, memory } = usage(server)
				const next = $.evolve({
					cpu: keep($.model.cpu, cpu),
					memory: keep($.model.memory, memory),
					power,
				})
				// Its world is made by now, or saved. On the way there it would be measured for nothing.
				return power !== $.model.power && (power === 'running' || isOff(power))
					? next.run(MeasureStorage.make({ coreId, serverId: server.serverId }))
					: next
			},
		},
		// As often as a Core measures.
		subscriptions: () => [
			Subscription.make(
				'sample',
				Stream.tick('5 seconds').pipe(
					Stream.drop(1),
					Stream.map(() => Message.Sampled()),
				),
			),
		],
		view: (h, model) => {
			const { server } = h.props
			const now = usage(server)
			const { ramAsNumber } = AsyncResult.getOrElse(
				h.queries.preferences,
				() => DEFAULT_PREFERENCES,
			)
			const bytes = useFormatBytes(h.reads.intl)
			const megabytes = (count: number) => bytes(count * 1024 ** 2, 1)
			const { storage } = h.queries
			const stored = AsyncResult.getOrElse(storage, () => null)
			const stat = (id: 'cpu' | 'memory', icon: typeof CpuIcon) =>
				ServerStatCard(h, {
					title: h.reads.intl.formatMessage(messages[id]),
					icon,
					...(id === 'memory' && ramAsNumber
						? {
								value: megabytes(server.memoryUsedMb ?? 0),
								secondary: `/ ${megabytes(server.memoryMb)}`,
							}
						: { value: `${now[id].toFixed(2)}%` }),
					background: ServerStatsSparkline(h, {
						id: `server-${id}-fill`,
						data: model[id],
						max: GRAPH_MAX,
						warning: now[id] >= WARNING_PERCENT,
					}),
				})
			return h.div
				.class('flex shrink-0 select-none flex-col items-center gap-3 tabular-nums md:flex-row')
				.children(
					stat('cpu', CpuIcon),
					stat('memory', DatabaseIcon),
					// Only the Core's owner may ask what is on its disk.
					!AsyncResult.isFailure(storage) &&
						ServerStatCard(h, {
							title: h.reads.intl.formatMessage(messages.storage),
							icon: FolderOpenIcon,
							href: AppRoute.ServerManageFiles.href({ params: { id: server.serverId } }),
							valueContent: h.span.class('whitespace-nowrap').children(
								stored === null
									? // Holds the line until the Core has measured it.
										'\u00a0'
									: [
											h.span.class('@[220px]:hidden').children(bytes(stored, 0)),
											h.span.class('hidden @[220px]:inline').children(bytes(stored, 1)),
										],
							),
						}),
				)
		},
	})
	.pipe(Component.provide([ServerPreferences.layer, ServerStorage.layer, MeasureStorage.layer]))
