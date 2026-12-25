import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Server } from '@amberite/contracts/core'
import type { MinecraftAccountRequired } from '@amberite/contracts/playing'
import {
	PopupNotification,
	StandardPopup,
} from '@amberite/ui/components/nav/PopupNotificationPanel'
import { InstanceReadyToast } from '@amberite/ui/components/notifications/NotificationToast'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as Struct from 'effect/Struct'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { ActionFailed, JoinServerProject } from '../playing/commands.ts'
import { LaunchErrorModal } from '../playing/components/LaunchErrorModal.ts'
import { MinecraftRequiredModal } from '../playing/components/MinecraftRequiredModal.ts'
import { UpdateServerPackModal } from '../playing/components/UpdateServerPackModal.ts'
import { ServerUpdate, ServerUpdates } from '../playing/serverUpdates.ts'
import { ModpackExport, WriteModpack } from '../playing/writeModpack.ts'
import { AppRoute } from '../routes.ts'
import { PlayServer, WaitForInstall } from '../servers/play.ts'
import { RevealExport } from '../troubleshooting/debug-exports.ts'

const messages = defineMessages({
	exportComplete: { id: 'app.export-modal.export-complete', defaultMessage: 'Export complete' },
	exportCompleteText: {
		id: 'app.export-modal.export-complete-description',
		defaultMessage: '{name} was exported successfully.',
	},
	installComplete: { id: 'app.popup.server-installed.title', defaultMessage: 'Install complete' },
	installCompleteText: {
		id: 'app.popup.server-installed.text',
		defaultMessage: '{name} is installed and ready to play.',
	},
	updateComplete: { id: 'app.popup.server-updated.title', defaultMessage: 'Update complete' },
	updateCompleteText: {
		id: 'app.popup.server-updated.text',
		defaultMessage: '{name} has been updated and is ready to play.',
	},
	launchGame: { id: 'notifications.instance-ready.launch-game', defaultMessage: 'Launch game' },
	instance: { id: 'notifications.instance-ready.open-instance', defaultMessage: 'Instance' },
})

const Hosted = { coreId: Schema.String, server: Server, instanceId: Schema.String }

const Popup = UiSchema.TaggedEnum({
	/** A modpack was saved at `path`. Closes by itself. */
	ExportComplete: { path: Schema.String },
	/** The instance that plays a server project finished installing. */
	ServerInstalled: { projectId: Schema.String, instanceId: Schema.String, name: Schema.String },
	/** That instance finished moving to the modpack version its server runs now. */
	ServerUpdated: { projectId: Schema.String, instanceId: Schema.String, name: Schema.String },
	/** The owner's instance of a server on a Core finished installing. */
	HostedServerInstalled: Hosted,
})
type Popup = typeof Popup.Type

const PopupsMessage = UiSchema.TaggedEnum({
	Added: { popup: Popup },
	/** Adds `HostedServerInstalled` once that instance is installed. */
	AwaitedInstall: Hosted,
	EndedInstall: { installed: Schema.Boolean, ...Hosted },
	/** Writes a modpack, then adds `ExportComplete`. */
	StartedModpackExport: ModpackExport.fields,
	FailedModpackExport: { reason: Schema.String },
	Closed: { id: Schema.Number },
	/** The pointer is over a popup, which then stays. */
	Hovered: { id: Schema.NullOr(Schema.Number) },
})

const Listed = Schema.Array(Schema.Struct({ id: Schema.Number, popup: Popup }))

const receives = ['Added', 'AwaitedInstall', 'StartedModpackExport', 'Closed', 'Hovered'] as const

/** The popups that outlive the page or dialog that shows them: `$.send(Popups, AddedPopup.ExportComplete({ path }))`. */
export const Popups = Component.sharedKey({
	name: 'Popups',
	schema: Listed,
	message: PopupsMessage,
	receives,
})
export const { StartedModpackExport } = PopupsMessage
export const AddedPopup = {
	ExportComplete: (popup: { readonly path: string }) =>
		PopupsMessage.Added({ popup: Popup.ExportComplete(popup) }),
	ServerInstalled: (popup: {
		readonly projectId: string
		readonly instanceId: string
		readonly name: string
	}) => PopupsMessage.Added({ popup: Popup.ServerInstalled(popup) }),
	ServerUpdated: (popup: {
		readonly projectId: string
		readonly instanceId: string
		readonly name: string
	}) => PopupsMessage.Added({ popup: Popup.ServerUpdated(popup) }),
	/** Shows once the instance is installed. */
	HostedServerInstalled: (popup: {
		readonly coreId: string
		readonly server: Server
		readonly instanceId: string
	}) => PopupsMessage.AwaitedInstall(popup),
}

const PopupsModel = Schema.Struct({
	popups: Listed,
	nextId: Schema.Number,
	hovered: Schema.NullOr(Schema.Number),
})

const added = (model: typeof PopupsModel.Type, popup: Popup): typeof PopupsModel.Type => ({
	...model,
	popups: [...model.popups, { id: model.nextId, popup }],
	nextId: model.nextId + 1,
})

/** Keeps the popups anything `view` draws adds. It adds no element; `AppPopups` draws them. */
export const ProvidePopups = Html.component({
	name: 'Popups',
	model: PopupsModel,
	message: PopupsMessage,
	reads: { intl: I18n },
	shares: {
		key: Popups,
		value: ({ model }) => model.popups,
		schema: Listed,
		receives,
	},
	restore: false,
}).make({
	init: () => ({ popups: [], nextId: 0, hovered: null }),
	update: {
		Added: ($, { popup }) => $.set(added($.model, popup)),
		AwaitedInstall: ($, { coreId, server, instanceId }) =>
			$.run(
				WaitForInstall.make({ instanceId }).pipe(
					Command.map((installed) =>
						PopupsMessage.EndedInstall({ installed, coreId, server, instanceId }),
					),
				),
			),
		EndedInstall: ($, { installed, coreId, server, instanceId }) =>
			installed
				? $.set(added($.model, Popup.HostedServerInstalled({ coreId, server, instanceId })))
				: $.model,
		StartedModpackExport: ($, pack) =>
			$.run(
				WriteModpack.make(Struct.omit(pack, ['_tag'])).pipe(
					Command.match({
						onSuccess: () =>
							PopupsMessage.Added({ popup: Popup.ExportComplete({ path: pack.path }) }),
						onFailure: ({ reason }) => PopupsMessage.FailedModpackExport({ reason }),
					}),
				),
			),
		FailedModpackExport: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		Closed: ($, { id }) =>
			$.evolve({ popups: (popups) => popups.filter((each) => each.id !== id) }),
		Hovered: ($, { id }) => $.evolve({ hovered: id }),
	},
	subscriptions: ({ model }) =>
		model.popups.map(
			({ id, popup }) =>
				popup._tag === 'ExportComplete' &&
				model.hovered !== id &&
				Subscription.make('close', id, (id) =>
					Stream.fromEffect(Effect.as(Effect.sleep('30 seconds'), PopupsMessage.Closed({ id }))),
				),
		),
	parts: () => ({}),
})

const Message = UiSchema.TaggedEnum({
	Closed: { id: Schema.Number },
	Hovered: { id: Schema.NullOr(Schema.Number) },
	ClickedOpenFolder: { id: Schema.Number, path: Schema.String },
	ClickedLaunch: { id: Schema.Number, projectId: Schema.String, instanceId: Schema.String },
	ClickedLaunchHosted: { id: Schema.Number, coreId: Schema.String, server: Server },
	LaunchedHosted: { instanceId: Schema.String },
	ClickedInstance: { id: Schema.Number, instanceId: Schema.String },
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedLaunch: { failure: ActionFailed },
	ClosedLaunchError: {},
	FailedOpening: { reason: Schema.String },
	NeededUpdate: { update: ServerUpdate },
	UpdatedPack: { instanceId: Schema.String },
	ClosedPackUpdate: { instanceId: Schema.String },
	Done: {},
})

const instanceRoute = (instanceId: string): typeof AppRoute.Type => ({
	_tag: 'InstanceContent',
	params: { id: instanceId },
	search: {},
})

const failedLaunch = (error: MinecraftAccountRequired | ActionFailed) =>
	error._tag === 'MinecraftAccountRequired'
		? Message.NeededMinecraftAccount()
		: Message.FailedLaunch({ failure: error })

const AppPopupsNoDeps = Html.component({
	name: 'AppPopups',
	model: Schema.Struct({
		minecraftRequired: Schema.Boolean,
		launchFailure: Schema.NullOr(ActionFailed),
		/** The server modpacks to move to, asked about or being installed. */
		packUpdates: Schema.Array(ServerUpdate.cases.Modpack),
	}),
	message: Message,
	reads: { intl: I18n, popups: Popups },
	queries: { instances: { query: LocalInstances, args: () => ({}) } },
}).make({
	init: () => ({ minecraftRequired: false, launchFailure: null, packUpdates: [] }),
	subscriptions: () => [
		Subscription.make('server-updates', null, () =>
			Stream.unwrap(Effect.map(ServerUpdates, Stream.fromQueue)).pipe(
				Stream.map((update) => Message.NeededUpdate({ update })),
			),
		),
	],
	update: {
		Closed: ($, { id }) => $.send(Popups, PopupsMessage.Closed({ id })),
		Hovered: ($, { id }) => $.send(Popups, PopupsMessage.Hovered({ id })),
		ClickedOpenFolder: ($, { id, path }) =>
			$.send(Popups, PopupsMessage.Closed({ id })).run(
				RevealExport.make({ path }).pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: (reason) => Message.FailedOpening({ reason }),
					}),
				),
			),
		ClickedLaunch: ($, { id, projectId, instanceId }) =>
			$.send(Popups, PopupsMessage.Closed({ id })).run(
				JoinServerProject.make({ projectId, instanceId }).pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: failedLaunch,
					}),
				),
			),
		ClickedLaunchHosted: ($, { id, coreId, server }) =>
			$.send(Popups, PopupsMessage.Closed({ id })).run(
				PlayServer.make({ coreId, server }).pipe(
					Command.match({
						// The install dialog belongs to the server's own page, and this instance exists.
						onSuccess: (outcome) =>
							'instanceId' in outcome
								? Message.LaunchedHosted({ instanceId: outcome.instanceId })
								: Message.Done(),
						onFailure: failedLaunch,
					}),
				),
			),
		LaunchedHosted: ($, { instanceId }) =>
			$.run(Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop)),
		ClickedInstance: ($, { id, instanceId }) =>
			$.send(Popups, PopupsMessage.Closed({ id })).run(
				Router.push(AppRoute, instanceRoute(instanceId)).pipe(Command.asNoop),
			),
		NeededMinecraftAccount: ($) => $.evolve({ minecraftRequired: true }),
		ClosedMinecraftRequired: ($) => $.evolve({ minecraftRequired: false }),
		FailedLaunch: ($, { failure }) => $.evolve({ launchFailure: () => failure }),
		ClosedLaunchError: ($) => $.evolve({ launchFailure: () => null }),
		FailedOpening: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		NeededUpdate: ($, { update }) =>
			update._tag === 'Updated'
				? $.send(Popups, AddedPopup.ServerUpdated(update))
				: $.model.packUpdates.some(({ instanceId }) => instanceId === update.instanceId)
					? $.model
					: $.evolve({ packUpdates: (updates) => [...updates, update] }),
		UpdatedPack: ($, { instanceId }) => {
			const update = $.model.packUpdates.find((each) => each.instanceId === instanceId)
			return update === undefined
				? $.model
				: $.send(
						Popups,
						AddedPopup.ServerUpdated({
							projectId: update.serverProjectId,
							instanceId,
							name: update.to.title,
						}),
					)
		},
		ClosedPackUpdate: ($, { instanceId }) =>
			$.evolve({
				packUpdates: (updates) => updates.filter((each) => each.instanceId !== instanceId),
			}),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const { intl, popups } = h.reads
		const t = intl.formatMessage
		const instances = AsyncResult.isSuccess(h.queries.instances) ? h.queries.instances.value : []
		const ready = (
			id: number,
			name: string,
			instanceId: string,
			launch: typeof Message.Type,
			updated = false,
		) =>
			StandardPopup(h, {
				intl,
				type: 'success',
				title: t(updated ? messages.updateComplete : messages.installComplete),
				text: t(updated ? messages.updateCompleteText : messages.installCompleteText, { name }),
				buttons: [
					{ label: t(messages.launchGame), onClick: launch },
					{ label: t(messages.instance), onClick: Message.ClickedInstance({ id, instanceId }) },
				],
				onDismiss: Message.Closed({ id }),
			})
		return h.div.class('contents').children(
			popups.map(({ id, popup }) =>
				PopupNotification(h)
					.key(`${id}`)
					.on('pointerenter', Message.Hovered({ id }))
					.on('pointerleave', Message.Hovered({ id: null }))
					.children(
						Popup.match(popup, {
							ExportComplete: ({ path }) =>
								StandardPopup(h, {
									intl,
									type: 'success',
									title: t(messages.exportComplete),
									text: t(messages.exportCompleteText, {
										name: path.split(/[\\/]/).at(-1) ?? path,
									}),
									buttons: [
										{
											label: t(commonMessages.openInFolderButton),
											icon: FolderOpenIcon,
											onClick: Message.ClickedOpenFolder({ id, path }),
										},
									],
									onDismiss: Message.Closed({ id }),
								}),
							ServerInstalled: ({ projectId, instanceId, name }) =>
								ready(id, name, instanceId, Message.ClickedLaunch({ id, projectId, instanceId })),
							ServerUpdated: ({ projectId, instanceId, name }) =>
								ready(
									id,
									name,
									instanceId,
									Message.ClickedLaunch({ id, projectId, instanceId }),
									true,
								),
							HostedServerInstalled: ({ coreId, server, instanceId }) =>
								InstanceReadyToast(h, {
									key: `${id}`,
									intl,
									icon: InstanceIcon(h, {
										key: `ready-icon:${id}`,
										props: {
											instanceId,
											name: server.name,
											iconPath: instances.find((each) => each.id === instanceId)?.iconPath ?? null,
											size: '44px',
										},
									}),
									name: server.name,
									onLaunch: Message.ClickedLaunchHosted({ id, coreId, server }),
									onOpenInstance: Message.ClickedInstance({ id, instanceId }),
									onDismiss: Message.Closed({ id }),
								}),
						}),
					),
			),
			model.packUpdates.map(({ instanceId, from, to }) =>
				UpdateServerPackModal(h, {
					key: `update-pack:${instanceId}`,
					props: { instanceId, from, to },
					onEmit: {
						Updated: () => Message.UpdatedPack({ instanceId }),
						Closed: () => Message.ClosedPackUpdate({ instanceId }),
					},
				}),
			),
			MinecraftRequiredModal(h, {
				props: { open: model.minecraftRequired },
				onEmit: { Closed: () => Message.ClosedMinecraftRequired() },
			}),
			LaunchErrorModal(h, {
				key: 'launch-error',
				props: { failure: model.launchFailure },
				onEmit: { Closed: () => Message.ClosedLaunchError() },
			}),
		)
	},
})

/** Draws the popups `ProvidePopups` keeps and does what their buttons say. */
export const AppPopups = AppPopupsNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LocalInstances.layer,
			RevealExport.layer,
			JoinServerProject.layer,
			PlayServer.layer,
		),
	),
)
