import { CoreReachable, CoreServers } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { CoreRef, CoreRemoval, RemoveCore } from '../removeCore.ts'
import { listed, powerLabel, powerTone, reachOf, runs, type ServerOnCore } from '../servers.ts'

const Message = UiSchema.TaggedEnum({ ...CoreRemoval, ClickedRemove: { core: CoreRef } })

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
	message: Message,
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
		update: {
			ClickedRemove: ($, { core }) => $.run(RemoveCore.make({ core })),
			Removed: ($) => $.model,
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h) => {
			const names = new Map(h.props.cores.map((core) => [core.id, core.name]))
			const all: Array<ServerOnCore> = []
			let offline = 0
			const gone = h.props.cores.filter(
				(core) => reachOf(h.queries.reachable, core.id) === 'notOnAccount',
			)
			for (const { args, result } of h.queries.servers) {
				if (gone.some((core) => core.id === args.coreId)) continue
				const servers = AsyncResult.isSuccess(result)
					? result.value
					: AsyncResult.isFailure(result)
						? (Option.getOrUndefined(result.previousSuccess)?.value ?? [])
						: []
				if (AsyncResult.isFailure(result) || reachOf(h.queries.reachable, args.coreId) !== 'online')
					offline += 1
				for (const server of servers)
					all.push({ coreId: args.coreId, coreName: names.get(args.coreId) ?? '', server })
			}
			const shown = listed(all, h.props.search)
			return h.div.class('flex flex-col gap-3').children(
				gone.map((core) =>
					Admonition(h, {
						type: 'critical',
						body: `${core.name} is no longer on your account.`,
						actions: [
							Button(h, { disabled: h.isRunning(RemoveCore) })
								.attr('aria-label', `Remove ${core.name}`)
								.on('click', Message.ClickedRemove({ core }))
								.children(UnlinkIcon(h), 'Remove'),
						],
					}).key(`gone-${core.id}`),
				),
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
	.pipe(Component.provide(Layer.mergeAll(CoreServers.layer, CoreReachable.layer, RemoveCore.layer)))
