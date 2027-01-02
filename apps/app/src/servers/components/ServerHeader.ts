import { Cores } from '@amberite/client-runtime/core'
import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { PublishPreview } from '@amberite/client-runtime/queries/sharing'
import { Server } from '@amberite/contracts/core'
import type { Project } from '@amberite/contracts/modrinth'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { PageHeaderActions } from '@amberite/ui/components/base/page-header/page-header-actions'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import SlashIcon from '@modrinth/assets/icons/slash.svg?view'
import StopCircleIcon from '@modrinth/assets/icons/stop-circle.svg?view'
import TimerIcon from '@modrinth/assets/icons/timer.svg?view'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { CopyText } from '../../CopyText.ts'
import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { copiedAddress, copyAddressLabel } from '../copiedAddress.ts'
import { answer, isUp, joinAddress, runs } from '../servers.ts'
import { isUnshared, unsharedQueries } from '../unshared.ts'
import { ServerIcon } from './ServerIcon.ts'
import { Uptime } from './Uptime.ts'

const messages = defineMessages({
	configuring: {
		id: 'servers.manage.header.configuring',
		defaultMessage: 'Configuring server...',
	},
	linkedTo: { id: 'servers.manage.header.linked-to', defaultMessage: 'Linked to' },
	settings: { id: 'servers.manage.header.settings', defaultMessage: 'Server settings' },
	startingServer: { id: 'servers.power.starting-server', defaultMessage: 'Starting server...' },
	installing: { id: 'servers.power.installing', defaultMessage: 'Installing...' },
	start: { id: 'servers.power.start', defaultMessage: 'Start' },
	restart: { id: 'servers.power.restart', defaultMessage: 'Restart' },
	stop: { id: 'servers.power.stop', defaultMessage: 'Stop' },
	stopping: { id: 'servers.power.stopping', defaultMessage: 'Stopping' },
	kill: { id: 'servers.power.kill', defaultMessage: 'Kill server' },
	forceStop: { id: 'servers.power.force-stop-options', defaultMessage: 'Force stop options' },
	isStarting: { id: 'servers.power.is-starting', defaultMessage: 'Your server is starting' },
	failed: {
		id: 'servers.power.failed',
		defaultMessage:
			'Failed to {action, select, start {start} stop {stop} restart {restart} other {kill}} server',
	},
})

const Action = Schema.Literals(['start', 'stop', 'restart', 'kill'])

const Message = UiSchema.TaggedEnum({
	ClickedPower: { action: Action },
	ClosedPush: { pushed: Schema.Boolean },
	ToggledPowerMenu: { open: Schema.Boolean },
	ChangedPower: {},
	FailedPower: { action: Action, message: Schema.String },
	ClickedCopyAddress: { address: Schema.String },
	CopiedAddress: {},
	ClickedSettings: {},
})

const ServerHeaderEvents = UiSchema.TaggedEnum({ OpenedSettings: {} })

export class SetServerPower extends Command.Service<SetServerPower>()('servers/SetPower', {
	args: { coreId: Schema.String, serverId: Schema.String, action: Action },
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
							(message) => Message.FailedPower({ action, message }),
						),
					),
		),
	)
}

const setPower = (
	{ coreId, server }: { readonly coreId: string; readonly server: Server },
	action: typeof Action.Type,
) => SetServerPower.make({ coreId, serverId: server.serverId, action })

/** What a server runs, its address, how long it is up and the `project` it follows. */
export const serverFacts = <M>(
	h: Html.H<M>,
	{
		intl,
		coreId,
		server,
		project,
		onCopy,
	}: {
		readonly intl: VIntl
		readonly coreId: string
		readonly server: Server
		readonly project: Project | null
		readonly onCopy: (address: string) => M
	},
) => {
	const t = intl.formatMessage
	const address = joinAddress(server)
	return [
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
				tooltip: t(copyAddressLabel),
				action: onCopy(address),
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
					t(messages.linkedTo),
					Avatar(h, {
						key: 'project',
						props: { src: project.iconUrl ?? null, alt: project.title, size: '24px' },
					}),
					project.title,
				],
			}),
	]
}

/**
 * A server's icon, name and what it runs, with its power buttons and settings. `onlyActions` leaves
 * just the buttons, for a server shown inside its instance's page.
 */
export const ServerHeader = Html.component({
	name: 'ServerHeader',
	props: Schema.Struct({
		coreId: Schema.String,
		coreName: Schema.String,
		server: Server,
		isOwner: Schema.Boolean,
		/** Whether the server's Core answers now. */
		live: Schema.Boolean,
		/** Why power can't change now, such as while a backup is made. */
		busy: Schema.NullOr(Schema.String),
		onlyActions: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		/** What was asked of the server and not answered yet. */
		pending: Schema.NullOr(Action),
		powerMenuOpen: Schema.Boolean,
		/** What the server does once its unshared changes are pushed, while the user reviews them. */
		pushing: Schema.NullOr(Schema.Literals(['start', 'restart'])),
	}),
	restore: (model) => ({ ...model, pending: null, powerMenuOpen: false, pushing: null }),
	message: Message,
	events: ServerHeaderEvents,
	reads: { intl: I18n },
	queries: {
		project: {
			query: GetProject,
			args: ({ props }) =>
				props.server.upstream === null ? undefined : { id: props.server.upstream.projectId },
		},
		...unsharedQueries,
	},
})
	.make({
		init: () => ({ pending: null, powerMenuOpen: false, pushing: null }),
		update: {
			ClickedPower: ($, { action }) =>
				(action === 'start' || action === 'restart') && isUnshared($.queries.preview)
					? $.evolve({ pushing: action })
					: $.evolve({ pending: action }).run(setPower($.props, action)),
			ClosedPush: ($, { pushed }) => {
				const { pushing } = $.model
				return pushed && pushing !== null
					? $.evolve({ pushing: null, pending: pushing }).run(setPower($.props, pushing))
					: $.evolve({ pushing: null })
			},
			ToggledPowerMenu: ($, { open }) => $.evolve({ powerMenuOpen: open }),
			ChangedPower: ($) => $.evolve({ pending: null }),
			FailedPower: ($, { action, message }) =>
				$.evolve({ pending: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed, { action }),
							text: message,
							type: 'error',
						},
					}),
				),
			ClickedCopyAddress: ($, { address }) =>
				$.run(CopyText.make({ text: address }).pipe(Command.map(() => Message.CopiedAddress()))),
			CopiedAddress: ($) => $.send(Notifications, copiedAddress($.reads.intl)),
			ClickedSettings: ($) => $.emit(ServerHeaderEvents.OpenedSettings()),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const { coreId, coreName, server, live, busy, onlyActions = false } = h.props
			const size = onlyActions ? 'lg' : 'xl'
			const { power } = server
			const project = AsyncResult.isSuccess(h.queries.project) ? h.queries.project.value : null
			const unavailable = !live || busy !== null
			const blocked = unavailable || model.pending !== null
			const starting = power === 'starting'
			const why = starting ? t(messages.isStarting) : busy
			const red = { type: 'colored', color: 'red', size } as const

			const stop = (stopping: boolean) =>
				SplitButton(h, {
					key: 'stop',
					...red,
					// A restart waits for the server to stop, so one that hangs has to be killed.
					disabled: unavailable || (model.pending !== null && model.pending !== 'restart'),
					primary: Button(h, { ...red, disabled: blocked || stopping })
						.attr('title', busy ?? undefined)
						.on('click', Message.ClickedPower({ action: 'stop' }))
						.children(
							StopCircleIcon(h).attr('aria-hidden', 'true'),
							t(stopping ? messages.stopping : messages.stop),
						),
					menuLabel: t(messages.forceStop),
					open: model.powerMenuOpen,
					onOpenChange: (open) => Message.ToggledPowerMenu({ open }),
					options: [
						{
							id: 'kill',
							label: t(messages.kill),
							icon: SlashIcon,
							onPick: Message.ClickedPower({ action: 'kill' }),
						},
					],
				})
			const waiting = (label: string) =>
				Button(h, { type: 'colored', color: 'brand', size, disabled: true })
					.class('shrink-0')
					.children(LoaderCircleIcon(h).class('size-5').attr('aria-hidden', 'true'), label)

			const powerButtons =
				model.pending === 'start'
					? [waiting(t(messages.startingServer))]
					: server.installing
						? [waiting(t(messages.installing))]
						: isUp(power)
							? [
									Tooltip(h, {
										key: 'restart',
										text: why,
										trigger: Button(h, {
											type: 'colored',
											color: 'orange',
											size,
											disabled: blocked || starting,
										})
											.on('click', Message.ClickedPower({ action: 'restart' }))
											.children(UpdatedIcon(h).attr('aria-hidden', 'true'), t(messages.restart)),
									}),
									stop(false),
								]
							: power === 'stopping'
								? [stop(true)]
								: [
										Tooltip(h, {
											key: 'start',
											text: why,
											trigger: Button(h, {
												type: 'colored',
												color: 'brand',
												size,
												disabled: blocked || server.needsSetup,
											})
												.on('click', Message.ClickedPower({ action: 'start' }))
												.children(PlayIcon(h).attr('aria-hidden', 'true'), t(messages.start)),
										}),
									]

			const settings = t(messages.settings)
			const actions = PageHeaderActions(h).children(
				...powerButtons,
				Tooltip(h, {
					key: 'settings',
					text: settings,
					trigger: IconButton(h, { label: settings, size })
						.on('click', Message.ClickedSettings())
						.children(SettingsIcon(h)),
				}),
				model.pushing !== null &&
					PublishModal(h, {
						key: 'push',
						props: {
							instanceId: server.serverId,
							serverCoreId: null,
							server: { coreId, running: isUp(power), before: model.pushing },
						},
						onEmit: {
							Closed: ({ pushed }) => Message.ClosedPush({ pushed: pushed !== null }),
						},
					}),
			)
			if (onlyActions) return actions
			return PageHeader(h, {
				title: server.name,
				rowClass: 'md:items-center',
				leading: [
					ServerIcon(h, {
						key: 'icon',
						props: {
							coreId,
							coreName,
							serverId: server.serverId,
							icon: server.icon,
							size: 'header',
						},
					}),
				],
				metadata: [
					server.needsSetup
						? PageHeaderMetadata(h).children(
								PageHeaderMetadataItem(h, {
									icon: SettingsIcon,
									class: 'font-semibold',
									children: [t(messages.configuring)],
								}),
							)
						: PageHeaderMetadata(h).children(
								serverFacts(h, {
									intl: h.reads.intl,
									coreId,
									server,
									project,
									onCopy: (address) => Message.ClickedCopyAddress({ address }),
								}),
							),
				],
				actions: [actions],
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				GetProject.layer,
				ServerPlayers.layer,
				PublishPreview.layer,
				SetServerPower.layer,
				CopyText.layer,
			),
		),
	)
