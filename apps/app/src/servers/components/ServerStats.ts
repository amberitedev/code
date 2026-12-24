import { Server } from '@amberite/contracts/core'
import { ServerStatCard } from '@amberite/ui/components/servers/ServerStatCard'
import { ServerStatsSparkline } from '@amberite/ui/components/servers/ServerStatsSparkline'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import CpuIcon from '@modrinth/assets/icons/cpu.svg?view'
import DatabaseIcon from '@modrinth/assets/icons/database.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	cpu: { id: 'servers.stats.cpu', defaultMessage: 'CPU' },
	memory: { id: 'servers.stats.memory', defaultMessage: 'Memory' },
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
	props: Schema.Struct({ server: Server }),
	model: Schema.Struct({ cpu: Graph, memory: Graph }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: ({ props }) => {
		const { cpu, memory } = usage(props.server)
		return { cpu: keep(EMPTY, cpu), memory: keep(EMPTY, memory) }
	},
	update: {
		Sampled: ($) => {
			const { cpu, memory } = usage($.props.server)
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
		const now = usage(h.props.server)
		const stat = (id: 'cpu' | 'memory', icon: typeof CpuIcon) =>
			ServerStatCard(h, {
				title: h.reads.intl.formatMessage(messages[id]),
				icon,
				value: `${now[id].toFixed(2)}%`,
				background: ServerStatsSparkline(h, {
					id: `server-${id}-fill`,
					data: model[id],
					max: GRAPH_MAX,
					warning: now[id] >= WARNING_PERCENT,
				}),
			})
		return h.div
			.class('flex shrink-0 select-none flex-col items-center gap-3 tabular-nums md:flex-row')
			.children(stat('cpu', CpuIcon), stat('memory', DatabaseIcon))
	},
})
