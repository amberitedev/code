import type { Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import { reachOf } from '@amberite/client-runtime/instanceList'
import { Cores } from '@amberite/client-runtime/core'
import { WatchAccounts } from '@amberite/client-runtime/queries/desktop'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import {
	CoreReachable,
	CoreServers,
	ServerBackups,
	ServerInstalls,
} from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { ErrorInformationCard } from '@amberite/ui/components/base/ErrorInformationCard'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { ServerStatCard } from '@amberite/ui/components/servers/ServerStatCard'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import CpuIcon from '@modrinth/assets/icons/cpu.svg?view'
import DatabaseBackupIcon from '@modrinth/assets/icons/database-backup.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import LayoutTemplateIcon from '@modrinth/assets/icons/layout-template.svg?view'
import MemoryIcon from '@modrinth/assets/icons/memory-stick.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { ContentList } from '../../content/components/ContentList.ts'
import { FileList, FilesPlace } from '../../files/FileList.ts'
import { ShareHistory } from '../../sharing/components/ShareHistory.ts'
import { DownloadFromCore, InstallModpackOnCore, Transfer } from '../files.ts'
import { answer, isUp, joinAddress } from '../servers.ts'
import { Activity } from './Activity.ts'
import { Backups } from './Backups.ts'
import { Console } from './Console.ts'
import { ServerHeader } from './ServerHeader.ts'
import { ServerSettingsModal } from './ServerSettingsModal.ts'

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
	ToggledSettings: { open: Schema.Boolean },
	ClickedRetry: {},
	Retried: {},
	ClickedDownload: { coreId: Schema.String, file: Schema.Literals(['World', 'Modpack']) },
	ClickedInstallModpack: { coreId: Schema.String },
	Transferred: { title: Schema.String, transfer: Transfer },
	ClickedCancelInstall: { coreId: Schema.String, executionId: Schema.String },
	Failed: { title: Schema.String, message: Schema.String },
	ClickedCheckReach: { coreId: Schema.String },
	CheckedReach: {},
	FailedCheckReach: { message: Schema.String },
	CancelledInstall: {},
})

/** Asks every Core for its servers again. */
export class RetryServers extends Command.Service<RetryServers>()('servers/RetryServers', {
	args: {},
	success: Message,
	invalidates: () => [CoreServers],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.succeed(Message.Retried())))
}

/** Stops an install and undoes what it did. */
export class CancelInstall extends Command.Service<CancelInstall>()('servers/CancelInstall', {
	args: { coreId: Schema.String, executionId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, executionId }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.CancelWorkflow({ executionId })),
					).pipe(
						answer(
							() => Message.CancelledInstall(),
							(message) => Message.Failed({ title: 'Could not cancel the install', message }),
						),
					),
		),
	)
}

/** Asks the Core to test the server from the internet; the report arrives on the server's feed. */
export class CheckServerReach extends Command.Service<CheckServerReach>()('servers/CheckReach', {
	args: { coreId: Schema.String, serverId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.CheckReachability({ serverId })),
					).pipe(
						answer(
							() => Message.CheckedReach(),
							(message) => Message.FailedCheckReach({ message }),
						),
					),
		),
	)
}

const messages = defineMessages({
	overview: { id: 'servers.manage.tab.overview', defaultMessage: 'Overview' },
	play: { id: 'servers.manage.tab.play', defaultMessage: 'Play' },
	content: { id: 'servers.manage.tab.content', defaultMessage: 'Content' },
	files: { id: 'servers.manage.tab.files', defaultMessage: 'Files' },
	backups: { id: 'servers.manage.tab.backups', defaultMessage: 'Backups' },
	activity: { id: 'servers.manage.tab.activity', defaultMessage: 'Activity' },
	history: { id: 'servers.manage.tab.history', defaultMessage: 'History' },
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
			subpages: [`/hosting/manage/${id}/content/`],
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
			label: t(messages.activity),
			href: AppRoute.ServerManageAccess.href(params),
			icon: HistoryIcon,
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

const fraction = ({ current, total }: { readonly current: number; readonly total: number }) =>
	total === 0 ? 0 : current / total

const memory = (server: Server) =>
	server.memoryUsedMb === null
		? `${(server.memoryMb / 1024).toFixed(1)} GB`
		: `${(server.memoryUsedMb / 1024).toFixed(1)} / ${(server.memoryMb / 1024).toFixed(1)} GB`

const CARD =
	'flex flex-col gap-2 rounded-2xl border border-solid border-surface-4 bg-surface-3 p-4 card-shadow'

/** The Play tab: where players join, and who is on. */
const play = (
	h: Html.H<typeof Message.Type>,
	coreId: string,
	server: Server,
	checking: boolean,
) => {
	const address = joinAddress(server)
	const report = server.reachability
	return h.div.class('flex flex-col gap-4').children(
		h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Play'),
		h.div.class(CARD).children(
			h.span.class('font-semibold text-contrast').children('Server address'),
			address === null
				? h.span
						.class('text-secondary')
						.children("Players on your network join at this computer's address.")
				: CopyCode(h, { key: 'address', props: { text: address } }),
			report !== null
				? h.div
						.class('flex flex-col gap-1 text-sm')
						.children(
							h.span.class('text-contrast').children(report.title),
							report.nextStep !== null && h.span.class('text-secondary').children(report.nextStep),
						)
				: h.span
						.class('text-sm text-secondary')
						.children(
							isUp(server.power)
								? 'Not checked from the internet yet.'
								: 'Start the server to check whether players can join from the internet.',
						),
			isUp(server.power) &&
				h.div.children(
					Button(h, { disabled: checking })
						.on('click', Message.ClickedCheckReach({ coreId }))
						.children(checking ? 'Checking...' : report === null ? 'Check now' : 'Check again'),
				),
		),
		h.div
			.class(CARD)
			.children(
				h.span.class('font-semibold text-contrast').children('Online now'),
				server.players === null || server.players.length === 0
					? h.span.class('text-secondary').children('Nobody is playing.')
					: h.ul
							.class('m-0 flex list-none flex-col gap-1 p-0')
							.children(server.players.map((player) => h.li.key(player).children(player))),
			),
	)
}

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
 * A server's page under its header and tabs. It finds the server among the Cores' live lists, so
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
	}),
	model: Schema.Struct({
		settingsOpen: Schema.Boolean,
	}),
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
		installs: {
			queryMany: ServerInstalls,
			args: ({ props }) =>
				props.cores.map((core) => ({ coreId: core.id, serverId: props.serverId })),
		},
		backups: {
			query: ServerBackups,
			args: ({ props, queries }) => {
				const found = findServer(queries.servers, props.serverId)
				return found === null ? undefined : { coreId: found.coreId, serverId: props.serverId }
			},
		},
		accounts: { query: WatchAccounts, args: () => ({}) },
		instances: { query: LocalInstances, args: () => ({}) },
	},
})
	.make({
		init: () => ({ settingsOpen: false }),
		update: {
			ToggledSettings: ($, { open }) => $.evolve({ settingsOpen: open }),
			ClickedRetry: ($) => $.run(RetryServers.make({})),
			Retried: ($) => $.model,
			CancelledInstall: ($) => $.model,
			ClickedCheckReach: ($, { coreId }) =>
				$.run(CheckServerReach.make({ coreId, serverId: $.props.serverId })),
			CheckedReach: ($) => $.model,
			ClickedDownload: ($, { coreId, file }) =>
				$.run(
					DownloadFromCore.make({
						coreId,
						file: { _tag: file, serverId: $.props.serverId },
						name: file === 'World' ? 'world' : 'modpack',
						extension: file === 'World' ? 'zip' : 'mrpack',
					}).pipe(
						Command.map((transfer) =>
							Message.Transferred({
								title:
									file === 'World'
										? 'Could not download the world'
										: 'Could not export the modpack',
								transfer,
							}),
						),
					),
				),
			ClickedInstallModpack: ($, { coreId }) =>
				$.run(
					InstallModpackOnCore.make({ coreId, serverId: $.props.serverId }).pipe(
						Command.map((transfer) =>
							Message.Transferred({ title: 'Could not install the modpack', transfer }),
						),
					),
				),
			Transferred: ($, { title, transfer }) =>
				transfer._tag === 'Failed'
					? $.send(
							Notifications,
							NotificationChange.Added({
								notification: { title, text: transfer.message, type: 'error' },
							}),
						)
					: $.model,
			ClickedCancelInstall: ($, { coreId, executionId }) =>
				$.run(CancelInstall.make({ coreId, executionId })),
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
			FailedCheckReach: ($, { message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: { title: 'Could not check the server', text: message, type: 'error' },
					}),
				),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { servers } = h.queries
			const found = findServer(servers, h.props.serverId)
			if (found === null) {
				if (servers.some(({ result }) => AsyncResult.isInitial(result)))
					return h.div.class('contents')
				const unreachable = servers.some(({ result }) => AsyncResult.isFailure(result))
				return serverError(h, h.reads.intl, unreachable, Message.ClickedRetry())
			}
			const { coreId, server, told } = found
			const live = told && reachOf(h.queries.reachable, coreId) === 'online'
			const installs = h.queries.installs.flatMap(({ args, result }) =>
				args.coreId === coreId && AsyncResult.isSuccess(result) ? result.value : [],
			)
			const backingUp = AsyncResult.isSuccess(h.queries.backups)
				? h.queries.backups.value.activeOperations[0]
				: undefined
			const up = isUp(server.power)
			const tab = h.props.tab
			const coreName = h.props.cores.find((core) => core.id === coreId)?.name ?? ''
			const where = { _tag: 'Core' as const, coreId, name: coreName }
			const history = historyOf(
				coreId,
				server,
				AsyncResult.isSuccess(h.queries.accounts)
					? (h.queries.accounts.value.signedIn?.userId ?? null)
					: null,
				AsyncResult.isSuccess(h.queries.instances) ? h.queries.instances.value : [],
			)
			// The console fills what is left of the page; the other tabs grow past it.
			const fill = tab === 'overview'
			const page = h.div.class(
				'relative mx-auto box-border flex w-full min-w-0 flex-col gap-4 px-6 pb-6',
				fill ? 'flex-1' : 'min-h-[calc(100svh-100px)]',
			)
			return h.div.class('w-full pt-6', fill ? 'flex min-h-full flex-col' : 'h-full').children(
				page.children(
					h.div.class('w-full', fill && 'shrink-0').children(
						ServerHeader(h, {
							key: `header-${server.serverId}`,
							props: {
								coreId,
								coreName,
								server,
								live,
								busy:
									backingUp === undefined
										? null
										: t(
												backingUp.operationType === 'create'
													? messages.backupCreating
													: messages.backupRestoring,
											),
							},
							onEmit: { OpenedSettings: () => Message.ToggledSettings({ open: true }) },
						}),
					),
					h.div.class('-mb-3', fill && 'shrink-0').children(
						NavTabs(h, {
							key: 'tabs',
							props: {
								links: tabs(t, h.props.serverId, history !== null),
								replace: true,
								pageNav: true,
								// A type's own address is still the Content tab.
								...(tab === 'content'
									? {
											route: AppRoute.ServerManageContent.href({
												params: { id: h.props.serverId },
											}),
										}
									: {}),
							},
						}),
					),
					h.div.class('flex w-full flex-1 flex-col gap-4').children(
						!live &&
							h.div
								.attr('role', 'status')
								.class(
									'flex w-full flex-row items-center gap-4 rounded-2xl bg-bg-orange p-4 text-sm text-contrast',
								)
								.children(t(messages.reconnecting)),
						installs.map((run) =>
							run.status._tag === 'Failed'
								? Admonition(h, {
										type: 'critical',
										header: 'The install failed',
										body: run.status.error.message,
										actions: [
											Button(h, { loading: h.isRunning(CancelInstall) })
												.on(
													'click',
													Message.ClickedCancelInstall({ coreId, executionId: run.executionId }),
												)
												.children('Cancel install'),
										],
									}).key(run.executionId)
								: Admonition(h, {
										type: 'info',
										header: 'Installing',
										body:
											run.progress === null ? '' : `${Math.round(fraction(run.progress) * 100)}%`,
										progress: run.progress === null ? undefined : fraction(run.progress),
									}).key(run.executionId),
						),
						tab === 'overview' &&
							h.div.class('flex flex-col gap-4').children(
								h.div.class('grid grid-cols-1 gap-4 md:grid-cols-3').children(
									ServerStatCard(h, {
										title: 'CPU',
										icon: CpuIcon,
										value: server.cpuPercent === null ? '-' : `${server.cpuPercent.toFixed(0)}%`,
									}),
									ServerStatCard(h, { title: 'Memory', icon: MemoryIcon, value: memory(server) }),
									ServerStatCard(h, {
										title: 'Players',
										icon: UsersIcon,
										value: String(server.players?.length ?? 0),
									}),
								),
								h.div.class('flex flex-wrap gap-2').children(
									Button(h, { loading: h.isRunning(DownloadFromCore) })
										.on('click', Message.ClickedDownload({ coreId, file: 'World' }))
										.children('Download world'),
									Button(h, { disabled: server.needsSetup })
										.on('click', Message.ClickedDownload({ coreId, file: 'Modpack' }))
										.children('Export modpack'),
									Button(h, {
										disabled: up || server.installing,
										loading: h.isRunning(InstallModpackOnCore),
									})
										.attr('title', up ? 'Stop the server to install a modpack' : undefined)
										.on('click', Message.ClickedInstallModpack({ coreId }))
										.children('Install modpack'),
								),
								h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Console'),
								Console(h, {
									key: `console-${server.serverId}`,
									props: { coreId, serverId: server.serverId, running: server.power === 'running' },
								}),
							),
						tab === 'play' && play(h, coreId, server, h.isRunning(CheckServerReach)),
						tab === 'backups' &&
							Backups(h, {
								key: `backups-${server.serverId}`,
								props: { coreId, serverId: server.serverId, running: up },
							}),
						tab === 'access' &&
							Activity(h, {
								key: `activity-${server.serverId}`,
								props: { coreId, serverId: server.serverId },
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
							ContentList(h, {
								key: `content-${server.serverId}`,
								props: {
									where,
									instanceId: server.serverId,
									...(h.props.projectType === undefined
										? {}
										: { projectType: h.props.projectType }),
								},
							}),
						tab === 'files' &&
							FileList(h, {
								key: `files-${server.serverId}`,
								props: { where, instanceId: server.serverId, ...h.props.files },
							}),
					),
					ServerSettingsModal(h, {
						key: 'settings',
						props: { open: model.settingsOpen, coreId, coreName, server },
						onEmit: { Closed: () => Message.ToggledSettings({ open: false }) },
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
				WatchAccounts.layer,
				LocalInstances.layer,
				RetryServers.layer,
				ServerInstalls.layer,
				CheckServerReach.layer,
				CancelInstall.layer,
				DownloadFromCore.layer,
				InstallModpackOnCore.layer,
			),
		),
	)
