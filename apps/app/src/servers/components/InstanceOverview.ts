import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { CoreServers } from '@amberite/client-runtime/servers'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceLogs } from '../../playing/components/InstanceLogs.ts'
import { coresOf, serversOf } from '../../sharing/linked-servers.ts'
import { Activity } from './Activity.ts'
import { OverviewColumns } from './OverviewColumns.ts'
import { ServerManage } from './ServerManage.ts'
import { ServerStats } from './ServerStats.ts'
import { ServerSwitch } from './ServerSwitch.ts'

/**
 * The instance's Overview tab: what its servers use together, their consoles as one and what people
 * did on any of them. An instance with one server shows that server's overview.
 */
export const InstanceOverview = Html.component({
	name: 'InstanceOverview',
	props: Schema.Struct({ instanceId: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) => {
			const { intl } = h.reads
			const instance = AsyncResult.getOrElse(h.queries.instances, () => []).find(
				({ id }) => id === h.props.instanceId,
			)
			if (instance === undefined) return h.div
			const servers = serversOf(instance, h.queries.cores, h.queries.servers)
			const [first] = servers
			if (first === undefined) return h.div
			const inside = {
				instanceId: instance.id,
				instanceName: instance.name,
				servers: servers.map(({ server }) => ({ id: server.serverId, name: server.name })),
			}
			if (servers.length === 1)
				return ServerManage(h, {
					key: `server:${first.server.serverId}`,
					props: {
						cores: coresOf(h.queries.cores).map(({ id, name }) => ({ id, name })),
						serverId: first.server.serverId,
						tab: 'overview',
						files: {},
						inside,
					},
				})
			const named = servers.map(({ coreId, server }) => ({
				coreId,
				serverId: server.serverId,
				name: server.name,
			}))
			// The console and the numbers start over when a server comes or goes.
			const key = named.map(({ serverId }) => serverId).join()
			return h.div.class('flex flex-col gap-4').children(
				h.div
					.class('flex min-h-[42px] items-center')
					.children(ServerSwitch(h, { intl, inside, page: 'overview', picked: null })),
				ServerStats(h, {
					key: `stats:${key}`,
					props: { servers: servers.map(({ coreId, server }) => ({ coreId, server })) },
				}),
				OverviewColumns(h, {
					intl,
					console: InstanceLogs(h, {
						key: `console:${key}`,
						props: { instanceId: instance.id, mixed: named },
					}),
					activity: Activity(h, {
						key: `activity:${key}`,
						props: { servers: named, alwaysTable: true },
					}),
				}),
			)
		},
	})
	.pipe(
		Component.provide(Layer.mergeAll(LocalInstances.layer, AccountCores.layer, CoreServers.layer)),
	)
