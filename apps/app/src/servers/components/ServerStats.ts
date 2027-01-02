import { Server } from '@amberite/contracts/core'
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
import { ServerStorage } from '../storage.ts'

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

const ServerAt = Schema.Struct({ coreId: Schema.String, server: Server })
type Servers = ReadonlyArray<typeof ServerAt.Type>

const total = (servers: Servers, of: (server: Server) => number | null) =>
	servers.reduce((sum, { server }) => sum + (of(server) ?? 0), 0)

const usedMb = (servers: Servers) => total(servers, (server) => server.memoryUsedMb)
const allottedMb = (servers: Servers) => total(servers, (server) => server.memoryMb)

const usage = (servers: Servers) => ({
	cpu: total(servers, (server) => server.cpuPercent),
	memory: (usedMb(servers) / Math.max(allottedMb(servers), 1)) * 100,
})

const keep = (graph: ReadonlyArray<number>, value: number) => [
	...graph.slice(1),
	Math.min(value, 100),
]

const Graph = Schema.Array(Schema.Number)
const EMPTY = Array.from({ length: GRAPH_SIZE }, () => 0)

/**
 * What a server uses now, over a graph of its last samples while this is open. More than one server
 * counts as one that uses what they all do.
 */
export const ServerStats = Html.component({
	name: 'ServerStats',
	props: Schema.Struct({ servers: Schema.Array(ServerAt) }),
	model: Schema.Struct({ cpu: Graph, memory: Graph }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		preferences: {
			queryMany: ServerPreferences,
			args: ({ props }) => props.servers.map(({ server }) => ({ serverId: server.serverId })),
		},
		storage: {
			queryMany: ServerStorage,
			args: ({ props }) =>
				props.servers.map(({ coreId, server }) => ({ coreId, serverId: server.serverId })),
		},
	},
})
	.make({
		init: ({ props }) => {
			const { cpu, memory } = usage(props.servers)
			return { cpu: keep(EMPTY, cpu), memory: keep(EMPTY, memory) }
		},
		update: {
			Sampled: ($) => {
				const { cpu, memory } = usage($.props.servers)
				return $.evolve({ cpu: keep($.model.cpu, cpu), memory: keep($.model.memory, memory) })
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
			const { servers } = h.props
			const now = usage(servers)
			const ramAsNumber = h.queries.preferences.some(
				({ result }) => AsyncResult.getOrElse(result, () => DEFAULT_PREFERENCES).ramAsNumber,
			)
			const bytes = useFormatBytes(h.reads.intl)
			const megabytes = (count: number) => bytes(count * 1024 ** 2, 1)
			const sizes = h.queries.storage.map(({ result }) => result)
			const known = sizes.flatMap((size) => AsyncResult.getOrElse(size, () => null) ?? [])
			const stored = known.length === 0 ? null : known.reduce((sum, size) => sum + size, 0)
			const only = servers.length === 1 ? servers[0]?.server.serverId : undefined
			const stat = (id: 'cpu' | 'memory', icon: typeof CpuIcon) =>
				ServerStatCard(h, {
					title: h.reads.intl.formatMessage(messages[id]),
					icon,
					...(id === 'memory' && ramAsNumber
						? {
								value: megabytes(usedMb(servers)),
								secondary: `/ ${megabytes(allottedMb(servers))}`,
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
					!sizes.every(AsyncResult.isFailure) &&
						ServerStatCard(h, {
							title: h.reads.intl.formatMessage(messages.storage),
							icon: FolderOpenIcon,
							href: only && AppRoute.ServerManageFiles.href({ params: { id: only } }),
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
	.pipe(Component.provide([ServerPreferences.layer, ServerStorage.layer]))
