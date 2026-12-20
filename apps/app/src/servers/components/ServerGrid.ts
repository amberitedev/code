import { CoreReachable, CoreServers } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import ServerIcon from '@modrinth/assets/icons/server.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { CoreRef, CoreRemoval, RemoveCore } from '../removeCore.ts'
import { listed, powerLabel, powerTone, reachOf, runs, type ServerOnCore } from '../servers.ts'

const Message = UiSchema.TaggedEnum({
	...CoreRemoval,
	ClickedRemove: { core: CoreRef },
	ClickedRetry: {},
	Retried: {},
	ClickedNewServer: {},
	ClickedCoreSettings: {},
	UpdatedSearch: { search: Schema.String },
})

export const ServerGridEvents = UiSchema.TaggedEnum({
	UpdatedSearch: { search: Schema.String },
	NewServer: {},
	CoreSettings: {},
})

/** Reads each Core's servers again, so a Core that was down is asked once more. */
class RetryServers extends Command.Service<RetryServers>()('servers/RetryServers', {
	args: { coreIds: Schema.Array(Schema.String) },
	success: Message,
	invalidates: ({ coreIds }) => coreIds.map((coreId) => CoreServers.entry({ coreId })),
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Retried())))
}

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
	events: ServerGridEvents,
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
			ClickedRetry: ($) =>
				$.run(RetryServers.make({ coreIds: $.props.cores.map((core) => core.id) })),
			Retried: ($) => $.model,
			ClickedNewServer: ($) => $.emit(ServerGridEvents.NewServer()),
			ClickedCoreSettings: ($) => $.emit(ServerGridEvents.CoreSettings()),
			UpdatedSearch: ($, { search }) => $.emit(ServerGridEvents.UpdatedSearch({ search })),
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
			const live = h.props.cores.length - gone.length
			// Only when every Core is down is there nothing to show, as in the old App.
			const unreachable = live > 0 && offline === live
			const loading = h.queries.servers.some(({ result }) => AsyncResult.isInitial(result))
			const centered = 'flex min-h-[60vh] grow items-center justify-center'
			const hasServers = !unreachable && all.length > 0
			return h.div.class('flex grow flex-col').children(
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
				hasServers &&
					h.div.class('mb-4 flex w-full flex-row items-center justify-between gap-2').children(
						h.h1.class('m-0 text-2xl font-extrabold text-contrast').children('Servers'),
						h.div.class('flex items-center gap-2').children(
							Input(h, {
								key: 'search',
								value: h.props.search,
								icon: SearchIcon,
								placeholder: 'Search servers',
								onInput: (value) => Message.UpdatedSearch({ search: String(value ?? '') }),
							}),
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.ClickedNewServer())
								.children(PlusIcon(h), 'New server'),
						),
					),
				unreachable
					? h.div.class(centered).children(
							EmptyState(h, {
								type: 'no-connection',
								heading: "Can't reach your Core",
								description:
									"Check that your Core is running and that you're online, then try again.",
								actions: [
									Button(h, { disabled: h.isRunning(RetryServers) })
										.on('click', Message.ClickedRetry())
										.children(UpdatedIcon(h), 'Try again'),
									Button(h)
										.on('click', Message.ClickedCoreSettings())
										.children(SettingsIcon(h), 'Core settings'),
								],
							}),
						)
					: loading
						? null
						: all.length === 0 && gone.length === 0 && h.props.search === ''
							? h.div.class(centered).children(
									EmptyState(h, {
										type: 'empty',
										heading: 'No servers yet',
										description: 'Create a server on your Core and play with your friends.',
										actions: [
											Button(h, { type: 'colored', color: 'brand', size: 'lg' })
												.on('click', Message.ClickedNewServer())
												.children(PlusIcon(h), 'New server'),
										],
									}),
								)
							: h.div.class('flex flex-col gap-3').children(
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
												type: 'no-search-result',
												heading: 'No servers match your search',
											})
										: shown.map((each) => row(h, each)),
								),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(CoreServers.layer, CoreReachable.layer, RemoveCore.layer, RetryServers.layer),
		),
	)
