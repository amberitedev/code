import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { CoreServers } from '@amberite/client-runtime/servers'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ContentList } from '../../content/components/ContentList.ts'
import { coresOf, serversOf } from '../../sharing/linked-servers.ts'
import { InstanceSettings, OpenedInstanceSettings } from '../../playing/openInstanceSettings.ts'

/** The Content tab, whose modpack card opens the page's own settings on Installation. */
export const InstanceContentTab = Html.component({
	name: 'InstanceContentTab',
	props: Schema.Struct({
		instanceId: Schema.String,
		projectType: Schema.optional(Schema.String),
	}),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({ OpenedInstallation: {} }),
	reads: { settings: InstanceSettings },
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
		update: {
			OpenedInstallation: ($) =>
				$.send(InstanceSettings, OpenedInstanceSettings({ section: 'installation' })),
		},
		view: (h) => {
			const instance = AsyncResult.getOrElse(h.queries.instances, () => []).find(
				({ id }) => id === h.props.instanceId,
			)
			return ContentList(h, {
				props: {
					where: { _tag: 'Local' },
					...h.props,
					servers:
						instance !== undefined &&
						serversOf(instance, h.queries.cores, h.queries.servers).length > 0,
				},
				onEmit: { OpenedInstallation: () => ({ _tag: 'OpenedInstallation' as const }) },
			})
		},
	})
	.pipe(
		Component.provide(Layer.mergeAll(LocalInstances.layer, AccountCores.layer, CoreServers.layer)),
	)
