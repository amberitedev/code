import type { Server } from '@amberite/contracts/core'
import { reachOf } from '@amberite/client-runtime/instanceList'
import { Cores } from '@amberite/client-runtime/core'
import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { CoreReachable, CoreServers, ServerInstalls } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { CopyCode } from '@amberite/ui/components/base/CopyCode'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { InlineEditableText } from '@amberite/ui/components/base/InlineEditableText'
import { NavTabs } from '@amberite/ui/components/base/NavTabs'
import { ServerStatCard } from '@amberite/ui/components/servers/ServerStatCard'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import CpuIcon from '@modrinth/assets/icons/cpu.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import MemoryIcon from '@modrinth/assets/icons/memory-stick.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SlashIcon from '@modrinth/assets/icons/slash.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TimerIcon from '@modrinth/assets/icons/timer.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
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
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { ShareHistory } from '../../sharing/components/ShareHistory.ts'
import { DownloadFromCore, InstallModpackOnCore, Transfer } from '../files.ts'
import { answer, isUp, joinAddress, powerLabel, powerTone, runs } from '../servers.ts'
import { Activity } from './Activity.ts'
import { Backups } from './Backups.ts'
import { Console } from './Console.ts'
import { PlayerAccess } from './PlayerAccess.ts'
import { ServerIcon } from './ServerIcon.ts'
import { Uptime } from './Uptime.ts'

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

/** What a server is told to apply after a push: the latest version of its instance's share. */
const Follow = Schema.Struct({
	coreId: Schema.String,
	instanceId: Schema.String,
	instanceName: Schema.String,
	sharedInstanceId: Schema.String,
})

const Message = UiSchema.TaggedEnum({
	ClickedPower: {
		coreId: Schema.String,
		action: Schema.Literals(['start', 'stop', 'restart', 'kill']),
	},
	ToggledPowerMenu: { open: Schema.Boolean },
	ClickedCopyAddress: { address: Schema.String },
	CopiedAddress: {},
	ChangedPower: {},
	FailedPower: { message: Schema.String },
	Renamed: { coreId: Schema.String, name: Schema.String },
	ClickedDownload: { coreId: Schema.String, file: Schema.Literals(['World', 'Modpack']) },
	ClickedInstallModpack: { coreId: Schema.String },
	Transferred: { title: Schema.String, transfer: Transfer },
	ClickedCancelInstall: { coreId: Schema.String, executionId: Schema.String },
	Failed: { title: Schema.String, message: Schema.String },
	ClickedCheckReach: { coreId: Schema.String },
	CheckedReach: {},
	FailedCheckReach: { message: Schema.String },
	ClickedPush: { players: Schema.Number },
	ClosedPush: { follow: Schema.NullOr(Follow) },
	AnsweredRestart: { restart: Schema.NullOr(Schema.Boolean) },
	Followed: { restart: Schema.Boolean },
})

/** Has the server apply the share's latest version, now with a restart or when it next stops. */
export class FollowServer extends Command.Service<FollowServer>()('servers/FollowServer', {
	args: { serverId: Schema.String, follow: Follow, restart: Schema.Boolean },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ serverId, follow: { coreId, instanceId, instanceName, sharedInstanceId }, restart }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							core.FollowInstance({
								serverId,
								instanceId,
								instanceName,
								sharedInstanceId,
								restart,
							}),
						),
					).pipe(
						answer(
							() => Message.Followed({ restart }),
							(message) => Message.Failed({ title: 'Server not updated', message }),
						),
					),
		),
	)
}

export class SetServerPower extends Command.Service<SetServerPower>()('servers/SetPower', {
	args: {
		coreId: Schema.String,
		serverId: Schema.String,
		action: Schema.Literals(['start', 'stop', 'restart', 'kill']),
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, action }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.SetPower({ serverId, action })),
					).pipe(
						answer(
							() => Message.ChangedPower(),
							(message) => Message.FailedPower({ message }),
						),
					),
		),
	)
}

/** Renames the server; the new name arrives on the Core's server list. */
class RenameServer extends Command.Service<RenameServer>()('servers/RenameServer', {
	args: { coreId: Schema.String, serverId: Schema.String, name: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, name }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							core.EditServer({ serverId, name, updateChannel: null }),
						),
					).pipe(
						answer(
							() => Message.ChangedPower(),
							(message) => Message.Failed({ title: 'Could not rename the server', message }),
						),
					),
		),
	)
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
							() => Message.ChangedPower(),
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

const CopyAddress = Command.make(
	'servers/CopyAddress',
	{ args: { address: Schema.String } },
	({ address }) =>
		Effect.promise(() => navigator.clipboard.writeText(address)).pipe(
			Effect.as(Message.CopiedAddress()),
		),
)

const tabs = (id: string) => {
	const params = { params: { id } }
	return [
		{ label: 'Overview', href: AppRoute.ServerManageOverview.href(params) },
		{ label: 'Play', href: AppRoute.ServerManagePlay.href(params) },
		{
			label: 'Content',
			href: AppRoute.ServerManageContent.href(params),
			subpages: [`/hosting/manage/${id}/content/`],
		},
		{ label: 'Files', href: AppRoute.ServerManageFiles.href(params) },
		{ label: 'Backups', href: AppRoute.ServerManageBackups.href(params) },
		{ label: 'Access', href: AppRoute.ServerManageAccess.href(params) },
		{ label: 'History', href: AppRoute.ServerManageHistory.href(params) },
	]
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
		/** Players on the server while the restart question is open. */
		asking: Schema.NullOr(Schema.Number),
		/** Whether the server restarts to apply, while the push is open. */
		pushing: Schema.NullOr(Schema.Struct({ restart: Schema.Boolean })),
		powerMenuOpen: Schema.Boolean,
	}),
	message: Message,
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
		project: {
			query: GetProject,
			args: ({ props, queries }) => {
				const upstream = findServer(queries.servers, props.serverId)?.server.upstream
				return upstream ? { id: upstream.projectId } : undefined
			},
		},
	},
})
	.make({
		init: () => ({ asking: null, pushing: null, powerMenuOpen: false }),
		update: {
			ClickedPush: ($, { players }) =>
				players > 0 ? $.evolve({ asking: players }) : $.evolve({ pushing: { restart: true } }),
			AnsweredRestart: ($, { restart }) =>
				$.evolve({ asking: null, pushing: restart === null ? null : { restart } }),
			ClosedPush: ($, { follow }) => {
				const pushing = $.model.pushing
				if (follow === null || pushing === null) return $.evolve({ pushing: null })
				return $.evolve({ pushing: null }).run(
					FollowServer.make({ serverId: $.props.serverId, follow, restart: pushing.restart }),
				)
			},
			Followed: ($, { restart }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: 'Update pushed',
							text: restart
								? 'A running server restarts to apply it.'
								: 'A running server takes it the next time it stops.',
							type: 'success',
						},
					}),
				),
			ClickedPower: ($, { coreId, action }) =>
				$.run(SetServerPower.make({ coreId, serverId: $.props.serverId, action })),
			ChangedPower: ($) => $.model,
			ToggledPowerMenu: ($, { open }) => $.evolve({ powerMenuOpen: open }),
			ClickedCopyAddress: ($, { address }) => $.run(CopyAddress.make({ address })),
			CopiedAddress: ($) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: 'Server address copied',
							text: "Your server's address has been copied to your clipboard.",
							type: 'success',
						},
					}),
				),
			ClickedCheckReach: ($, { coreId }) =>
				$.run(CheckServerReach.make({ coreId, serverId: $.props.serverId })),
			CheckedReach: ($) => $.model,
			Renamed: ($, { coreId, name }) =>
				name.trim() === ''
					? $.model
					: $.run(RenameServer.make({ coreId, serverId: $.props.serverId, name: name.trim() })),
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
			FailedPower: ($, { message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: "Could not change the server's power",
							text: message,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const found = findServer(h.queries.servers, h.props.serverId)
			if (found === null)
				return h.queries.servers.some(({ result }) => AsyncResult.isInitial(result))
					? h.div()
					: EmptyState(h, {
							type: 'no-search-result',
							heading: 'Server not found',
							description: 'It may have been deleted, or its Core is not one of yours.',
						})
			const { coreId, server, told } = found
			const live = told && reachOf(h.queries.reachable, coreId) === 'online'
			const installs = h.queries.installs.flatMap(({ args, result }) =>
				args.coreId === coreId && AsyncResult.isSuccess(result) ? result.value : [],
			)
			const up = isUp(server.power)
			const busy = h.isRunning(SetServerPower) || server.installing || !live
			const tab = h.props.tab
			const where = {
				_tag: 'Core' as const,
				coreId,
				name: h.props.cores.find((core) => core.id === coreId)?.name ?? '',
			}
			const address = joinAddress(server)
			const project = AsyncResult.isSuccess(h.queries.project) ? h.queries.project.value : null
			const stopping = server.power === 'stopping'
			const stop = { type: 'colored', color: 'red', size: 'xl' } as const
			return h.div.class('flex flex-col gap-4 p-6').children(
				PageHeader(h, {
					title: server.name,
					divider: false,
					bottomPadding: false,
					rowClass: 'md:items-center',
					leading: [
						ServerIcon(h, {
							key: 'icon',
							props: {
								coreId,
								coreName: where.name,
								serverId: server.serverId,
								icon: server.icon,
							},
						}),
					],
					titleSlot: [
						InlineEditableText(h, {
							key: `name-${server.serverId}`,
							props: {
								value: server.name,
								maxLength: 64,
								activationMode: 'icon',
								editLabel: 'Rename',
							},
							onEmit: {
								Input: () => undefined,
								Change: ({ value }) => Message.Renamed({ coreId, name: value }),
								Invalid: () => undefined,
								Editing: () => undefined,
							},
						}),
					],
					metadata: [
						PageHeaderMetadata(h).children(
							PageHeaderMetadataItem(h, {
								key: 'power',
								children: [
									h.span
										.class('font-semibold', powerTone(server))
										.children(
											live ? powerLabel(server) : `${powerLabel(server)}, Core not reachable`,
										),
								],
							}),
							runs(server) !== null &&
								PageHeaderMetadataItem(h, {
									key: 'runs',
									icon: getLoaderIcon(server.loader ?? 'vanilla'),
									children: [runs(server)],
								}),
							address !== null &&
								PageHeaderMetadataItem(h, {
									key: 'address',
									icon: LinkIcon,
									tooltip: 'Copy server address',
									action: Message.ClickedCopyAddress({ address }),
									children: [address],
								}),
							server.power === 'running' &&
								server.runningSince !== null &&
								PageHeaderMetadataItem(h, {
									key: 'uptime',
									icon: TimerIcon,
									class: 'tabular-nums',
									children: [
										Uptime(h, {
											key: 'uptime',
											props: { since: server.runningSince.epochMilliseconds },
										}),
									],
								}),
							project !== null &&
								PageHeaderMetadataItem(h, {
									key: 'project',
									to: AppRoute.Description.href({
										params: { id: project.id },
										search: { i: server.serverId, core: coreId },
									}),
									class: '!text-primary',
									children: [
										'Linked to',
										Avatar(h, {
											key: 'project',
											props: { src: project.iconUrl ?? null, alt: project.title, size: '24px' },
										}),
										project.title,
									],
								}),
						),
					],
					actions: [
						h.div.class('flex shrink-0 flex-wrap items-center gap-2').children(
							server.linkedInstance !== null &&
								Button(h, { size: 'xl', disabled: !live })
									.on('click', Message.ClickedPush({ players: server.players?.length ?? 0 }))
									.children(UploadIcon(h).attr('aria-hidden', 'true'), 'Push update'),
							up &&
								Button(h, { type: 'colored', color: 'orange', size: 'xl', disabled: busy })
									.on('click', Message.ClickedPower({ coreId, action: 'restart' }))
									.children(UpdatedIcon(h).attr('aria-hidden', 'true'), 'Restart'),
							up || stopping
								? SplitButton(h, {
										key: 'stop',
										...stop,
										disabled: h.isRunning(SetServerPower) || !live,
										primary: Button(h, { ...stop, disabled: busy || stopping })
											.on('click', Message.ClickedPower({ coreId, action: 'stop' }))
											.children(
												StopCircleIcon(h).attr('aria-hidden', 'true'),
												stopping ? 'Stopping' : 'Stop',
											),
										menuLabel: 'Force stop options',
										open: model.powerMenuOpen,
										onOpenChange: (open) => Message.ToggledPowerMenu({ open }),
										options: [
											{
												id: 'kill',
												label: 'Kill server',
												icon: SlashIcon,
												danger: true,
												onPick: Message.ClickedPower({ coreId, action: 'kill' }),
											},
										],
									})
								: Button(h, {
										type: 'colored',
										color: 'brand',
										size: 'xl',
										disabled: busy || server.needsSetup,
									})
										.on('click', Message.ClickedPower({ coreId, action: 'start' }))
										.children(PlayIcon(h).attr('aria-hidden', 'true'), 'Start'),
						),
					],
				}),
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
								body: run.progress === null ? '' : `${Math.round(fraction(run.progress) * 100)}%`,
								progress: run.progress === null ? undefined : fraction(run.progress),
							}).key(run.executionId),
				),
				NavTabs(h, {
					key: 'tabs',
					props: {
						links: tabs(h.props.serverId),
						// A type's own address is still the Content tab.
						...(tab === 'content'
							? { route: AppRoute.ServerManageContent.href({ params: { id: h.props.serverId } }) }
							: {}),
					},
				}),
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
					h.div.class('flex flex-col gap-8').children(
						PlayerAccess(h, {
							key: `players-${server.serverId}`,
							props: { coreId, serverId: server.serverId },
						}),
						Activity(h, {
							key: `activity-${server.serverId}`,
							props: { coreId, serverId: server.serverId },
						}),
					),
				tab === 'history' &&
					ShareHistory(h, {
						key: `history-${server.serverId}`,
						props: { where, instanceId: server.serverId },
					}),
				tab === 'content' &&
					ContentList(h, {
						key: `content-${server.serverId}`,
						props: {
							where,
							instanceId: server.serverId,
							...(h.props.projectType === undefined ? {} : { projectType: h.props.projectType }),
						},
					}),
				tab === 'files' &&
					FileList(h, {
						key: `files-${server.serverId}`,
						props: { where, instanceId: server.serverId, ...h.props.files },
					}),
				model.pushing !== null &&
					server.linkedInstance !== null &&
					PublishModal(h, {
						key: 'push',
						props: { instanceId: server.linkedInstance.id, serverCoreId: coreId },
						onEmit: {
							Closed: ({ pushed }) =>
								Message.ClosedPush({
									follow:
										pushed === null || server.linkedInstance === null
											? null
											: {
													coreId,
													instanceId: server.linkedInstance.id,
													instanceName: server.linkedInstance.name,
													sharedInstanceId: pushed,
												},
								}),
						},
					}),
				model.asking !== null &&
					NewModal(h, {
						key: 'players',
						props: { open: true, header: 'Players are online', maxWidth: '30rem' },
						onEmit: {
							Hide: () => Message.AnsweredRestart({ restart: null }),
							AfterHide: () => undefined,
						},
						slots: {
							body: h.div.class('flex flex-col gap-6').children(
								h.p
									.class('m-0')
									.children(
										`${model.asking === 1 ? '1 player is' : `${model.asking} players are`} on the server. Restarting now disconnects them.`,
									),
								h.div.class('flex flex-wrap justify-end gap-2').children(
									Button(h, {})
										.on('click', Message.AnsweredRestart({ restart: null }))
										.children('Cancel'),
									Button(h, {})
										.on('click', Message.AnsweredRestart({ restart: false }))
										.children('Apply on next stop'),
									Button(h, { type: 'colored', color: 'brand' })
										.on('click', Message.AnsweredRestart({ restart: true }))
										.children('Restart now'),
								),
							),
						},
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				CoreServers.layer,
				CoreReachable.layer,
				GetProject.layer,
				ServerInstalls.layer,
				SetServerPower.layer,
				FollowServer.layer,
				CheckServerReach.layer,
				RenameServer.layer,
				CancelInstall.layer,
				DownloadFromCore.layer,
				InstallModpackOnCore.layer,
			),
		),
	)
