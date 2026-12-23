import { reachOf, serversOnCores } from '@amberite/client-runtime/instanceList'
import { CoreReachable, CoreServers } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { GhostBlock } from '@amberite/ui/components/base/GhostBlock'
import { ServerListing } from './ServerListing.ts'
import { CoreRef, CoreRemoval, RemoveCore } from '../removeCore.ts'
import { listed } from '../servers.ts'

const messages = defineMessages({
	title: { id: 'servers.list.title', defaultMessage: 'Servers' },
	search: {
		id: 'servers.manage.search-placeholder',
		defaultMessage: 'Search {count} {count, plural, one {server} other {servers}}...',
	},
	newServer: { id: 'servers.manage.new-server-button', defaultMessage: 'New server' },
	yourServers: { id: 'servers.manage.your-servers-title', defaultMessage: 'Your servers' },
	noMatches: { id: 'servers.list.no-matches', defaultMessage: 'No servers match your search.' },
})

const Message = UiSchema.TaggedEnum({
	...CoreRemoval,
	ClickedRemove: { core: CoreRef },
	ClickedRetry: {},
	Retried: {},
	ClickedNewServer: {},
	ClickedCoreSettings: {},
	UpdatedSearch: { search: Schema.String },
	Waited: {},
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

/**
 * The servers of every Core in `cores` that match `search`, live: a rename, a start or a new
 * server shows as it happens. A Core that is off lists its servers as last seen.
 */
export const ServerGrid = Html.component({
	name: 'ServerGrid',
	props: Schema.Struct({ cores: Schema.Array(CoreRef), search: Schema.String }),
	model: Schema.Struct({
		/** The list has had a moment to answer, so ghost rows may stand in for it. */
		waited: Schema.Boolean,
	}),
	message: Message,
	events: ServerGridEvents,
	reads: { intl: I18n },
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
		init: () => ({ waited: false }),
		subscriptions: () => [
			Subscription.make('waited', null, () =>
				Stream.fromEffect(Effect.sleep('300 millis')).pipe(Stream.map(() => Message.Waited())),
			),
		],
		update: {
			Waited: ($) => $.evolve({ waited: true }),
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
		view: (h, model) => {
			// Content that replaces ghost rows fades in once; cached content shows at once.
			const reveal = model.waited
				? 'transition-opacity duration-150 motion-reduce:transition-none [@starting-style]:opacity-0'
				: undefined
			const t = h.reads.intl.formatMessage
			const { reachable, servers } = h.queries
			const { cores } = h.props
			const gone = cores.filter((core) => reachOf(reachable, core.id) === 'notOnAccount')
			// A feed that ended after answering is a Core with nothing more to say; only reach says it is down.
			const offline = servers.filter(
				({ args, result }) =>
					!gone.some((core) => core.id === args.coreId) &&
					((AsyncResult.isFailure(result) && Option.isNone(result.previousSuccess)) ||
						reachOf(reachable, args.coreId) !== 'online'),
			).length
			const all = serversOnCores(cores, servers, reachable)
			const shown = listed(all, h.props.search)
			const live = cores.length - gone.length
			// Only when every Core is down is there nothing to show, as in the old App.
			const unreachable = live > 0 && offline === live
			const loading = servers.some(({ result }) => AsyncResult.isInitial(result))
			const centered = 'flex min-h-[60vh] grow items-center justify-center'
			const listing = !unreachable && (loading ? model.waited : all.length > 0)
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
				listing &&
					h.div
						.class('mb-4 flex h-fit w-full flex-col items-center justify-between md:flex-row')
						.children(
							h.h1
								.class('m-0 w-full text-2xl font-semibold text-contrast')
								.children(t(messages.title)),
							h.div.class('flex w-full flex-row items-center justify-end gap-2').children(
								Input(h, {
									key: 'search',
									value: h.props.search,
									icon: SearchIcon,
									size: 'medium',
									clearable: true,
									disabled: loading,
									wrapperClass:
										'w-full md:w-72 !bg-transparent !shadow-[0_1px_1px_rgba(0,0,0,0.12)]',
									inputClass: '!text-sm',
									placeholder: t(messages.search, { count: all.length }),
									onInput: (value) => Message.UpdatedSearch({ search: String(value ?? '') }),
								}),
								Button(h, { type: 'colored', color: 'brand', size: 'lg' })
									.on('click', Message.ClickedNewServer())
									.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.newServer)),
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
						? model.waited
							? h.div
									.class('flex flex-col gap-3')
									.attr('aria-busy', 'true')
									.children(
										[1, 2, 3].map((row) =>
											h.div
												.key(`ghost-${row}`)
												.class(
													'flex items-center gap-4 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 card-shadow',
												)
												.children(
													GhostBlock(h).class('size-16 shrink-0 rounded-xl!'),
													h.div
														.class('flex flex-col gap-2.5')
														.children(
															GhostBlock(h).class('h-5 w-48'),
															GhostBlock(h).class('h-4 w-72'),
														),
												),
										),
									)
							: null
						: all.length === 0 && gone.length === 0 && h.props.search === ''
							? h.div.class(centered, reveal).children(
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
							: h.div.class('flex flex-col gap-3', reveal).children(
									offline > 0 &&
										h.p
											.class('m-0 text-sm text-secondary')
											.children(
												offline === 1
													? "Can't reach one of your Cores. Its servers show as last seen."
													: `Can't reach ${offline} of your Cores. Their servers show as last seen.`,
											),
									all.length > 0 &&
										h.h2
											.class('m-0 text-xl font-semibold text-primary')
											.children(t(messages.yourServers)),
									shown.length === 0
										? all.length > 0 &&
												h.div.class('text-secondary').children(t(messages.noMatches))
										: shown.map((each) =>
												ServerListing(h, {
													key: each.server.serverId,
													props: each,
												}),
											),
								),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(CoreServers.layer, CoreReachable.layer, RemoveCore.layer, RetryServers.layer),
		),
	)
