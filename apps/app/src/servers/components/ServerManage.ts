import type { Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import { reachOf } from '@amberite/client-runtime/instanceList'
import { WatchAccounts } from '@amberite/client-runtime/queries/desktop'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import {
	CoreReachable,
	CoreServers,
	ServerBackups,
	ServerInstalls,
} from '@amberite/client-runtime/servers'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ErrorInformationCard } from '@amberite/ui/components/base/ErrorInformationCard'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import LayoutTemplateIcon from '@modrinth/assets/icons/layout-template.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute, ServerOpens } from '../../routes.ts'
import { ContentList } from '../../content/components/ContentList.ts'
import { FileList, FilesPlace } from '../../files/FileList.ts'
import { InstanceLogs } from '../../playing/components/InstanceLogs.ts'
import { ShareHistory } from '../../sharing/components/ShareHistory.ts'
import { DeleteServer } from '../deleteServer.ts'
import { isUp } from '../servers.ts'
import { Activity } from './Activity.ts'
import { Backups } from './Backups.ts'
import { OverviewColumns } from './OverviewColumns.ts'
import { PlayerAccess } from './PlayerAccess.ts'
import { ConfigPushPrompt } from './ConfigPushPrompt.ts'
import { ServerBanners } from './ServerBanners.ts'
import { ServerHeader } from './ServerHeader.ts'
import { ServerInviteLink } from './ServerInviteLink.ts'
import { ServerOnboarding } from './ServerOnboarding.ts'
import { hasPackCard, ServerPackCard } from './ServerPackCard.ts'
import { ServerPlay } from './ServerPlay.ts'
import { ServerSettingsModal, ServerSettingsTab } from './ServerSettingsModal.ts'
import { ServerSetupModal } from './ServerSetupModal.ts'
import { ServerStats } from './ServerStats.ts'
import { ServersInside, ServerSwitch } from './ServerSwitch.ts'

export const ServerTab = Schema.Literals([
	'overview',
	'play',
	'content',
	'files',
	'backups',
	'access',
	'history',
])
export type ServerTab = typeof ServerTab.Type

const Message = UiSchema.TaggedEnum({
	Arrived: { open: ServerOpens },
	OpenedSettings: { tab: ServerSettingsTab },
	ClosedSettings: {},
	ConfirmedDelete: { coreId: Schema.String },
	Deleted: {},
	FailedDelete: { reason: Schema.String },
	ClickedSetUp: {},
	ClosedSetup: {},
	FinishedSetup: {},
	ClosedInvite: {},
	WroteFile: { path: Schema.String },
	AnsweredPush: {},
	ClickedRetry: {},
	Retried: {},
})

/** Asks every Core for its servers again. */
export class RetryServers extends Command.Service<RetryServers>()('servers/RetryServers', {
	args: {},
	success: Message,
	invalidates: () => [CoreServers],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Retried())))
}

const messages = defineMessages({
	overview: { id: 'servers.manage.tab.overview', defaultMessage: 'Overview' },
	play: { id: 'servers.manage.tab.play', defaultMessage: 'Play' },
	content: { id: 'servers.manage.tab.content', defaultMessage: 'Content' },
	files: { id: 'servers.manage.tab.files', defaultMessage: 'Files' },
	backups: { id: 'servers.manage.tab.backups', defaultMessage: 'Backups' },
	access: { id: 'servers.manage.tab.access', defaultMessage: 'Access' },
	history: { id: 'servers.manage.tab.history', defaultMessage: 'History' },
	installing: { id: 'servers.busy.installing', defaultMessage: 'Server is installing' },
	backupCreating: {
		id: 'servers.busy.backup-creating',
		defaultMessage: 'Backup creation in progress',
	},
	backupRestoring: {
		id: 'servers.busy.backup-restoring',
		defaultMessage: 'Backup restore in progress',
	},
	reconnecting: {
		id: 'servers.manage.reconnecting',
		defaultMessage: "Hang on, we're reconnecting to your server.",
	},
	unreachable: { id: 'servers.manage.unreachable', defaultMessage: "Can't reach your Core" },
	unreachableDescription: {
		id: 'servers.manage.unreachable-description',
		defaultMessage: "Check that your Core is running and that you're online, then try again.",
	},
	notFound: { id: 'servers.manage.not-found', defaultMessage: 'Server not found' },
	notFoundDescription: {
		id: 'servers.manage.not-found-description',
		defaultMessage: 'None of your Cores has this server.',
	},
	tryAgain: { id: 'servers.manage.try-again', defaultMessage: 'Try again' },
})

const routes = {
	overview: AppRoute.ServerManageOverview,
	play: AppRoute.ServerManagePlay,
	content: AppRoute.ServerManageContent,
	files: AppRoute.ServerManageFiles,
	backups: AppRoute.ServerManageBackups,
	access: AppRoute.ServerManageAccess,
	history: AppRoute.ServerManageHistory,
} satisfies Record<ServerTab, unknown>

const tabs = (t: VIntl['formatMessage'], id: string, history: boolean) => {
	const params = { params: { id } }
	return [
		{
			label: t(messages.overview),
			href: AppRoute.ServerManageOverview.href(params),
			icon: LayoutTemplateIcon,
		},
		{ label: t(messages.play), href: AppRoute.ServerManagePlay.href(params), icon: PlayIcon },
		{
			label: t(messages.content),
			href: AppRoute.ServerManageContent.href(params),
			icon: BoxesIcon,
		},
		{
			label: t(messages.files),
			href: AppRoute.ServerManageFiles.href(params),
			icon: FolderOpenIcon,
		},
		{
			label: t(messages.backups),
			href: AppRoute.ServerManageBackups.href(params),
			icon: DatabaseBackupIcon,
		},
		{
			label: t(messages.access),
			href: AppRoute.ServerManageAccess.href(params),
			icon: UsersIcon,
		},
		{
			label: t(messages.history),
			href: AppRoute.ServerManageHistory.href(params),
			icon: HistoryIcon,
			shown: history,
		},
	]
}

/**
 * Where a server's pushed versions are kept, for its owner: on its Core for its own share, or in
 * the instance it follows, if this machine has it. Null when it has none to show.
 */
export const historyOf = (
	coreId: string,
	server: Server,
	userId: string | null,
	instances: ReadonlyArray<Instance>,
) => {
	if (userId === null || server.ownerId !== userId) return null
	const linked = server.linkedInstance
	if (linked === null)
		return server.sharedInstanceId === null
			? null
			: { where: 'Core' as const, coreId, instanceId: server.serverId }
	const instance = instances.find((each) => each.id === linked.id)
	return instance === undefined || instance.sharedInstance?.role === 'member'
		? null
		: { where: 'Local' as const, instanceId: linked.id }
}

/** Goes to the instance's other servers, or Home, with no way back to the server that is gone. */
const leave = ({ inside }: { readonly inside?: typeof ServersInside.Type | undefined }) =>
	Router.replace(
		AppRoute,
		inside === undefined
			? { _tag: 'Home', params: {}, search: {} }
			: { _tag: 'InstanceWorlds', params: { id: inside.instanceId }, search: {} },
	).pipe(Command.asNoop)

type Feeds = ReadonlyArray<{
	readonly args: { readonly coreId: string }
	readonly result: AsyncResult.AsyncResult<ReadonlyArray<Server>, unknown>
}>

/** The server and its Core, as that Core last said, even while it is out of reach. */
const findServer = (feeds: Feeds, serverId: string) => {
	for (const { args, result } of feeds) {
		const servers = AsyncResult.isSuccess(result)
			? result.value
			: AsyncResult.isFailure(result)
				? (Option.getOrUndefined(result.previousSuccess)?.value ?? [])
				: []
		const server = servers.find((each) => each.serverId === serverId)
		if (server) return { coreId: args.coreId, server, told: AsyncResult.isSuccess(result) }
	}
	return null
}

/** Fills the page in place of a server: its Core can't be reached, or none of the Cores has it. */
export const serverError = <M>(h: Html.H<M>, intl: VIntl, unreachable: boolean, retry: M) =>
	h.div.class('flex min-h-[calc(100vh-4rem)] items-center justify-center text-contrast').children(
		ErrorInformationCard(h, {
			icon: TriangleAlertIcon,
			title: intl.formatMessage(unreachable ? messages.unreachable : messages.notFound),
			description: intl.formatMessage(
				unreachable ? messages.unreachableDescription : messages.notFoundDescription,
			),
			action: Button(h, { type: 'colored', color: 'brand', size: 'xl' })
				.on('click', retry)
				.children(intl.formatMessage(messages.tryAgain)),
		}),
	)

/**
 * A server's page under its header and tabs, or with `inside` what one tab of its instance's page
 * shows of it, under the switch between the instance's servers. It finds the server among the Cores' live lists, so
 * a rename or a start shows at once, and passes its Core to each tab.
 */
export const ServerManage = Html.component({
	name: 'ServerManage',
	props: Schema.Struct({
		cores: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
		serverId: Schema.String,
		tab: ServerTab,
		/** The one kind of content the Content tab lists. */
		projectType: Schema.optional(Schema.String),
		files: FilesPlace,
		/** What the link that led here opens. */
		open: Schema.optional(ServerOpens),
		inside: Schema.optional(ServersInside),
	}),
	model: Schema.Struct({
		/** The tab the settings window opens on. It stays while the window closes. */
		settings: Schema.Struct({ open: Schema.Boolean, tab: ServerSettingsTab }),
		settingUp: Schema.Boolean,
		/** The server was just set up, and its owner is offered a link to invite friends with. */
		inviting: Schema.Boolean,
		/** A file just saved in the Files tab, until the user says whether players get it. */
		wrote: Schema.NullOr(Schema.String),
	}),
	restore: (model) => ({ ...model, inviting: false, wrote: null }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		servers: {
			queryMany: CoreServers,
			args: ({ props }) => props.cores.map((core) => ({ coreId: core.id })),
		},
		// Watched so a Core that drops is reconnected while its page is open.
		reachable: {
			queryMany: CoreReachable,
			args: ({ props }) => props.cores.map((core) => ({ coreId: core.id })),
		},
		backups: {
			query: ServerBackups,
			args: ({ props, queries }) => {
				const found = findServer(queries.servers, props.serverId)
				return found === null ? undefined : { coreId: found.coreId, serverId: props.serverId }
			},
		},
		installs: {
			query: ServerInstalls,
			args: ({ props, queries }) => {
				const found = findServer(queries.servers, props.serverId)
				return found === null || !found.server.needsSetup
					? undefined
					: { coreId: found.coreId, serverId: props.serverId }
			},
		},
		accounts: { query: WatchAccounts, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
	},
})
	.make({
		init: () => ({
			settings: { open: false, tab: 'general' },
			settingUp: false,
			inviting: false,
			wrote: null,
		}),
		subscriptions: ({ props, model }) => [
			props.open !== undefined &&
				Subscription.make('arrived', props.open, (open) =>
					Stream.succeed(Message.Arrived({ open })),
				),
			// The page stays when its tab changes, so what the Files tab would ask goes with that tab.
			model.wrote !== null &&
				props.tab !== 'files' &&
				Subscription.make('left-files', null, () => Stream.succeed(Message.AnsweredPush())),
		],
		update: {
			// The link then forgets it, so that going back to this page does not open it again.
			Arrived: ($, { open }) =>
				$.evolve(
					open === 'setup'
						? { settingUp: true }
						: open === 'invite'
							? { inviting: true }
							: {
									settings: {
										open: true,
										tab: open === 'installation' ? 'installation' : 'general',
									},
								},
				).run(
					Router.replace(AppRoute, {
						_tag: 'ServerManageOverview',
						params: { id: $.props.serverId },
						search: {},
					}).pipe(Command.asNoop),
				),
			OpenedSettings: ($, { tab }) => $.evolve({ settings: { open: true, tab } }),
			ClosedSettings: ($) => $.evolve({ settings: { ...$.model.settings, open: false } }),
			ConfirmedDelete: ($, { coreId }) =>
				$.evolve({ settings: { ...$.model.settings, open: false } }).run(
					DeleteServer.make({ coreId, serverId: $.props.serverId }).pipe(
						Command.match({
							onSuccess: () => Message.Deleted(),
							onFailure: ({ reason }) => Message.FailedDelete({ reason }),
						}),
					),
				),
			Deleted: ($) => $.run(leave($.props)),
			FailedDelete: ($, { reason }) => {
				// The Core can delete a server and still fail to remove its files.
				const deleted = findServer($.queries.servers, $.props.serverId) === null
				return deleted
					? $.run(leave($.props))
					: $.send(
							Notifications,
							NotificationChange.Added({
								notification: { title: 'Could not delete the server', text: reason, type: 'error' },
							}),
						)
			},
			ClickedSetUp: ($) => $.evolve({ settingUp: true }),
			ClosedSetup: ($) => $.evolve({ settingUp: false }),
			FinishedSetup: ($) => $.evolve({ inviting: true }),
			ClosedInvite: ($) => $.evolve({ inviting: false }),
			WroteFile: ($, { path }) => $.evolve({ wrote: path }),
			AnsweredPush: ($) => $.evolve({ wrote: null }),
			ClickedRetry: ($) => $.run(RetryServers.make({})),
			Retried: ($) => $.model,
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { servers } = h.queries
			const found = findServer(servers, h.props.serverId)
			if (found === null) {
				if (
					h.isRunning(DeleteServer) ||
					servers.some(({ result }) => AsyncResult.isInitial(result))
				)
					return h.div.class('contents')
				const unreachable = servers.some(({ result }) => AsyncResult.isFailure(result))
				return serverError(h, h.reads.intl, unreachable, Message.ClickedRetry())
			}
			const { coreId, server, told } = found
			const live = told && reachOf(h.queries.reachable, coreId) === 'online'
			const backingUp = AsyncResult.isSuccess(h.queries.backups)
				? h.queries.backups.value.activeOperations[0]
				: undefined
			const busy =
				backingUp === undefined
					? null
					: t(
							backingUp.operationType === 'create'
								? messages.backupCreating
								: messages.backupRestoring,
						)
			const unchangeable = server.installing ? t(messages.installing) : busy
			const up = isUp(server.power)
			// A first install that failed keeps its banner on the normal page, to retry or dismiss there.
			const failedInstall =
				AsyncResult.isSuccess(h.queries.installs) &&
				h.queries.installs.value.some(({ status }) => status._tag === 'Failed')
			const settingUp = server.needsSetup && !server.installing && !failedInstall
			const { tab, inside } = h.props
			const coreName = h.props.cores.find((core) => core.id === coreId)?.name ?? ''
			const where = { _tag: 'Core' as const, coreId, name: coreName }
			const userId = AsyncResult.isSuccess(h.queries.accounts)
				? (h.queries.accounts.value.signedIn?.userId ?? null)
				: null
			const isOwner = userId !== null && server.ownerId === userId
			const history = historyOf(
				coreId,
				server,
				userId,
				AsyncResult.isSuccess(h.queries.instances) ? h.queries.instances.value : [],
			)
			const header = (onlyActions: boolean) =>
				ServerHeader(h, {
					key: `header-${server.serverId}`,
					props: { coreId, coreName, server, isOwner, live, busy, onlyActions },
					onEmit: { OpenedSettings: () => Message.OpenedSettings({ tab: 'general' }) },
				})
			const named = [{ coreId, serverId: server.serverId, name: server.name }]
			return h.div.class('h-full w-full', inside === undefined && 'pt-6').children(
				h.div
					.class(
						'relative mx-auto box-border flex w-full min-w-0 flex-col gap-4',
						inside === undefined && 'min-h-[calc(100svh-100px)] px-6 pb-6',
					)
					.children(
						inside !== undefined &&
							tab !== 'history' &&
							h.div.class('flex flex-wrap items-center justify-between gap-2').children(
								// The one server of an instance needs no switch where the instance has no page.
								inside.servers.length > 1 ||
									tab === 'content' ||
									tab === 'files' ||
									tab === 'access'
									? ServerSwitch(h, {
											intl: h.reads.intl,
											inside,
											page: tab,
											picked: server.serverId,
										})
									: h.h2.class('m-0 text-2xl font-semibold text-contrast').children(server.name),
								!settingUp && header(true),
							),
						inside === undefined && !settingUp && h.div.class('w-full').children(header(false)),
						settingUp &&
							h.div.class('mt-16').children(
								ServerOnboarding(h, {
									intl: h.reads.intl,
									isOwner,
									onSetUp: Message.ClickedSetUp(),
								}),
							),
						inside === undefined &&
							!settingUp &&
							h.div.class('-mb-3').children(
								NavTabs(h, {
									key: 'tabs',
									props: {
										links: tabs(t, h.props.serverId, history !== null),
										replace: true,
										pageNav: true,
										route: routes[tab].href({ params: { id: h.props.serverId } }),
									},
								}),
							),
						!settingUp &&
							h.div.class('flex w-full flex-1 flex-col gap-4').children(
								!live &&
									h.div
										.attr('role', 'status')
										.class(
											'flex w-full flex-row items-center gap-4 rounded-2xl bg-bg-orange p-4 text-sm text-contrast',
										)
										.children(
											LoaderCircleIcon(h).class('size-5 shrink-0').attr('aria-hidden', 'true'),
											t(messages.reconnecting),
										),
								ServerBanners(h, {
									key: `banners-${server.serverId}`,
									props: { coreId, server, isOwner },
								}),
								tab === 'overview' &&
									h.div.class('flex flex-col gap-4').children(
										ServerStats(h, {
											key: `stats-${server.serverId}`,
											props: { servers: [{ coreId, server }] },
										}),
										OverviewColumns(h, {
											intl: h.reads.intl,
											console: InstanceLogs(h, {
												key: `console-${server.serverId}`,
												props: {
													instanceId: server.serverId,
													server: {
														coreId,
														power: server.power,
														connected: live,
													},
												},
											}),
											activity: Activity(h, {
												key: `activity-${server.serverId}`,
												props: { servers: named, alwaysTable: true },
											}),
										}),
									),
								tab === 'play' &&
									ServerPlay(h, {
										key: `play-${server.serverId}`,
										props: {
											coreId,
											server,
											isOwner,
											...(unchangeable === null ? {} : { busy: unchangeable }),
										},
									}),
								tab === 'backups' &&
									Backups(h, {
										key: `backups-${server.serverId}`,
										props: {
											coreId,
											serverId: server.serverId,
											name: server.name,
											running: up,
											installing: server.installing,
										},
									}),
								tab === 'access' &&
									PlayerAccess(h, {
										key: `players-${server.serverId}`,
										props: { coreId, serverId: server.serverId, online: server.players ?? [] },
									}),
								tab === 'history' &&
									history !== null &&
									ShareHistory(h, {
										key: `history-${server.serverId}`,
										props: {
											where: history.where === 'Local' ? { _tag: 'Local' } : where,
											instanceId: history.instanceId,
										},
									}),
								tab === 'content' &&
									hasPackCard(server) &&
									ServerPackCard(h, {
										key: `pack-${server.serverId}`,
										props: {
											coreId,
											server,
											isOwner,
											...(unchangeable === null ? {} : { busy: unchangeable }),
										},
										onEmit: {
											OpenedInstallation: () => Message.OpenedSettings({ tab: 'installation' }),
										},
									}),
								tab === 'content' &&
									ContentList(h, {
										key: `content-${server.serverId}`,
										props: {
											where,
											instanceId: server.serverId,
											...(h.props.projectType === undefined
												? {}
												: { projectType: h.props.projectType }),
											provided: hasPackCard(server),
											// Its instance decides where each file goes.
											sides: server.linkedInstance === null,
											...(unchangeable === null ? {} : { busy: unchangeable }),
										},
										onEmit: {
											OpenedInstallation: () => Message.OpenedSettings({ tab: 'installation' }),
										},
									}),
								tab === 'files' && [
									FileList(h, {
										key: `files-${server.serverId}`,
										props: {
											where,
											instanceId: server.serverId,
											...h.props.files,
											...(unchangeable === null ? {} : { busy: unchangeable }),
										},
										onEmit: { Wrote: ({ path }) => Message.WroteFile({ path }) },
									}),
									ConfigPushPrompt(h, {
										key: `config-push-${server.serverId}`,
										props: { coreId, server, isOwner, wrote: model.wrote },
										onEmit: { Closed: () => Message.AnsweredPush() },
									}),
								],
							),
						ServerSetupModal(h, {
							key: 'setup',
							props: { open: model.settingUp, coreId, coreName, server },
							onEmit: {
								// Players of a server that follows an instance get that instance's share instead.
								Done: ({ plan }) =>
									plan._tag === 'Instance' ? undefined : Message.FinishedSetup(),
								Closed: () => Message.ClosedSetup(),
							},
						}),
						model.inviting &&
							ServerInviteLink(h, {
								key: 'invite',
								props: { coreId, server },
								onEmit: { Closed: () => Message.ClosedInvite() },
							}),
						ServerSettingsModal(h, {
							key: 'settings',
							props: { ...model.settings, coreId, coreName, server },
							onEmit: {
								Closed: () => Message.ClosedSettings(),
								Deleting: () => Message.ConfirmedDelete({ coreId }),
							},
						}),
					),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				CoreServers.layer,
				CoreReachable.layer,
				ServerBackups.layer,
				ServerInstalls.layer,
				WatchAccounts.layer,
				LocalInstances.layer,
				RetryServers.layer,
				DeleteServer.layer,
			),
		),
	)
