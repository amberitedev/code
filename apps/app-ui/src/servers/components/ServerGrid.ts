import { CoreReachable, CoreServers } from '@amberite/client-runtime/servers'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { listed, powerLabel, powerTone, reached, runs, type ServerOnCore } from '../servers.ts'

const CoreRef = Schema.Struct({ id: Schema.String, name: Schema.String })

/** One row of the list: the server's icon, name, what it runs, its Core and its power. */
const row = <M>(h: Html.H<M>, { coreName, server }: ServerOnCore) =>
	h.a
		.key(server.serverId)
		.attr('href', AppRoute.ServerManageOverview.href({ params: { id: server.serverId } }))
		.class(
			'flex items-center gap-4 rounded-2xl bg-bg-raised p-4 text-primary no-underline hover:brightness-110',
		)
		.children(
			h.div
				.class('flex size-16 shrink-0 items-center justify-center rounded-xl bg-button-bg')
				.children(ServerIcon(h).class('size-8 text-secondary')),
			h.div
				.class('flex min-w-0 grow flex-col gap-1')
				.children(
					h.span.class('truncate text-lg font-bold text-contrast').children(server.name),
					h.span
						.class('truncate text-sm text-secondary')
						.children([runs(server) ?? 'Not set up', coreName].join(' · ')),
				),
			h.span
				.class(`shrink-0 text-sm font-semibold ${powerTone(server)}`)
				.children(powerLabel(server)),
		)

/**
 * The servers of every Core in `cores` that match `search`, live: a rename, a start or a new
 * server shows as it happens. A Core that is off lists its servers as last seen.
 */
export const ServerGrid = Html.component({
	name: 'ServerGrid',
	props: Schema.Struct({ cores: Schema.Array(CoreRef), search: Schema.String }),
	model: Schema.Null,
	message: UiSchema.TaggedEnum({}),
	queries: {
		servers: {
			queryMany: CoreServers,
			args: ({ props }) => props.cores.map((core) => ({ coreId: core.id })),
		},
		// Watched so a Core that drops is reconnected while the list is open.
		reachable: {
			queryMany: CoreReachable,
			args: ({ props }) => props.cores.map((core) => ({ coreId: core.id })),
		},
	},
})
	.make({
		init: () => null,
		update: ($) => $.model,
		view: (h) => {
			const names = new Map(h.props.cores.map((core) => [core.id, core.name]))
			const all: Array<ServerOnCore> = []
			let offline = 0
			for (const { args, result } of h.queries.servers) {
				const servers = AsyncResult.isSuccess(result)
					? result.value
					: AsyncResult.isFailure(result)
						? (Option.getOrUndefined(result.previousSuccess)?.value ?? [])
						: []
				if (AsyncResult.isFailure(result) || !reached(h.queries.reachable, args.coreId))
					offline += 1
				for (const server of servers)
					all.push({ coreId: args.coreId, coreName: names.get(args.coreId) ?? '', server })
			}
			const shown = listed(all, h.props.search)
			return h.div.class('flex flex-col gap-3').children(
				offline > 0 &&
					h.p
						.class('m-0 text-sm text-secondary')
						.children(
							offline === 1
								? "Can't reach one of your Cores. Its servers show as last seen."
								: `Can't reach ${offline} of your Cores. Their servers show as last seen.`,
						),
				shown.length === 0
					? EmptyState(h, {
							type: h.props.search === '' ? 'no-documents' : 'no-search-result',
							heading: h.props.search === '' ? 'No servers yet' : 'No servers match',
							description:
								h.props.search === ''
									? 'Servers you make on your Cores show here.'
									: 'Try another name.',
						})
					: shown.map((each) => row(h, each)),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(CoreServers.layer, CoreReachable.layer)))
