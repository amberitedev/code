import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { Server } from '@amberite/contracts/core'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ManagedCard } from '../../content/components/ManagedCard.ts'
import { ManagedContentModal } from '../../content/components/ManagedContentModal.ts'
import { ConfirmInstallation } from '../../installation/ConfirmInstallation.ts'
import { AppRoute } from '../../routes.ts'
import { FollowServers, followProblemText } from '../../sharing/follow-servers.ts'
import { UnlinkInstance } from '../installCommands.ts'

const messages = defineMessages({
	modpackContent: { id: 'content.managed-card.modpack-content', defaultMessage: 'Modpack content' },
	instanceContent: {
		id: 'hosting.content.instance.content-header',
		defaultMessage: 'Instance content',
	},
	restartToApply: {
		id: 'hosting.content.instance.restart-to-apply',
		defaultMessage: 'Restart to apply',
	},
	retryUpdate: { id: 'hosting.content.instance.retry-update', defaultMessage: 'Retry update' },
	applyFailed: {
		id: 'hosting.content.instance.apply-failed',
		defaultMessage: 'Could not apply the update',
	},
	unlink: { id: 'hosting.content.instance.unlink', defaultMessage: 'Unlink from instance' },
	unlinkFailed: {
		id: 'hosting.content.failed-to-unlink',
		defaultMessage: 'Failed to unlink modpack',
	},
	updateWaiting: {
		id: 'hosting.content.instance.update-waiting',
		defaultMessage: 'Update applies when the server stops',
	},
	updateFailed: {
		id: 'hosting.content.instance.update-failed-status',
		defaultMessage: 'Last update failed',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedApply: {},
	ClickedSettings: {},
	ToggledMenu: { open: Schema.Boolean },
	ClickedUnlink: {},
	ConfirmedUnlink: {},
	CancelledUnlink: {},
	Done: {},
	Failed: { what: Schema.Literals(['applyFailed', 'unlinkFailed']), reason: Schema.String },
})

const ServerPackCardEvents = UiSchema.TaggedEnum({ OpenedInstallation: {} })

/** Whether `ServerPackCard` has something to show for the server. */
export const hasPackCard = (server: Server) =>
	server.linkedInstance !== null || server.uploadedModpack !== null

/**
 * What provides a server's content when that is no Modrinth modpack: the instance it follows, with
 * the update waiting for it, or the modpack file it was set up from.
 */
export const ServerPackCard = Html.component({
	name: 'ServerPackCard',
	props: Schema.Struct({
		coreId: Schema.String,
		server: Server,
		isOwner: Schema.Boolean,
		/** Why the server can't change now. */
		busy: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		viewing: Schema.Boolean,
		menuOpen: Schema.Boolean,
		unlinking: Schema.Boolean,
	}),
	message: Message,
	events: ServerPackCardEvents,
	reads: { intl: I18n },
	queries: {
		content: {
			query: LinkedModpackContent,
			args: ({ props: { coreId, server } }) => ({
				where: { _tag: 'Core' as const, coreId, name: '' },
				instanceId: server.serverId,
			}),
		},
	},
})
	.make({
		init: () => ({ viewing: false, menuOpen: false, unlinking: false }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedApply: ($) => {
				const { coreId, server } = $.props
				const followed = server.linkedInstance
				if (followed === null || followed.sharedInstanceId === null) return $.model
				return $.run(
					FollowServers.make({
						servers: [{ coreId, serverId: server.serverId, name: server.name }],
						instanceId: followed.id,
						instanceName: followed.name,
						sharedInstanceId: followed.sharedInstanceId,
						restart: true,
					}).pipe(
						Command.map(({ failed: [failed] }) =>
							failed === undefined
								? Message.Done()
								: Message.Failed({
										what: 'applyFailed',
										reason: followProblemText($.reads.intl, failed.problem),
									}),
						),
					),
				)
			},
			ClickedSettings: ($) => $.emit(ServerPackCardEvents.OpenedInstallation()),
			ToggledMenu: ($, { open }) => $.evolve({ menuOpen: open }),
			ClickedUnlink: ($) => $.evolve({ menuOpen: false, unlinking: true }),
			CancelledUnlink: ($) => $.evolve({ unlinking: false }),
			ConfirmedUnlink: ($) => {
				const { coreId, server } = $.props
				const next = $.evolve({ unlinking: false })
				return server.linkedInstance === null
					? next
					: next.run(
							UnlinkInstance.make({
								coreId,
								coreName: '',
								serverId: server.serverId,
								state: server.linkedInstance.state,
							}).pipe(
								Command.match({
									onSuccess: () => Message.Done(),
									onFailure: ({ reason }) => Message.Failed({ what: 'unlinkFailed', reason }),
								}),
							),
						)
			},
			Done: ($) => $.model,
			Failed: ($, { what, reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages[what]),
							text: reason,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const t = intl.formatMessage
			const { coreId, server, isOwner, busy } = h.props
			const { linkedInstance: followed, uploadedModpack: uploaded } = server
			const applying = h.isRunning(FollowServers)
			const disabled = busy !== undefined || applying || h.isRunning(UnlinkInstance)
			const name = followed?.name ?? uploaded?.name ?? server.name
			const manager = {
				name,
				iconUrl: null,
				href: followed
					? AppRoute.InstanceContent.href({ params: { id: followed.id }, search: {} })
					: undefined,
			}
			const card = {
				intl,
				manager,
				content: h.queries.content,
				disabled,
				onView: Message.ClickedView(),
				onSettings: Message.ClickedSettings(),
			}
			const actionLabel =
				followed?.state === 'pending'
					? t(messages.restartToApply)
					: followed?.state === 'failed'
						? t(messages.retryUpdate)
						: undefined
			return h.div.class('contents').children(
				followed
					? ManagedCard(h, {
							...card,
							title: followed.name,
							status:
								followed.state === 'pending'
									? t(messages.updateWaiting)
									: followed.state === 'failed'
										? (followed.error ?? t(messages.updateFailed))
										: undefined,
							installing:
								server.installing ||
								followed.state === 'downloading' ||
								followed.state === 'applying',
							...(isOwner
								? {
										menu: {
											open: model.menuOpen,
											onOpenChange: (open: boolean) => Message.ToggledMenu({ open }),
											options: [
												{
													id: 'unlink',
													label: t(messages.unlink),
													icon: UnlinkIcon,
													danger: true,
													onPick: Message.ClickedUnlink(),
												},
											],
										},
									}
								: {}),
							...(actionLabel !== undefined && isOwner
								? {
										action: {
											label: actionLabel,
											icon: ArrowLeftRightIcon,
											onClick: Message.ClickedApply(),
											running: applying,
										},
									}
								: {}),
						})
					: ManagedCard(h, {
							...card,
							title: t(messages.modpackContent),
							installing: server.installing,
							...(uploaded?.versionNumber == null
								? {}
								: { version: { number: uploaded.versionNumber } }),
						}),
				ConfirmInstallation(h, {
					key: 'unlink',
					props: {
						action: model.unlinking ? 'unlink' : null,
						of: { _tag: 'Server', coreId, serverId: server.serverId },
						packTitle: name,
						followsInstance: true,
						shiftSkips: false,
					},
					onEmit: {
						Confirmed: () => Message.ConfirmedUnlink(),
						Cancelled: () => Message.CancelledUnlink(),
					},
				}),
				ManagedContentModal(h, {
					key: 'view',
					props: {
						open: model.viewing,
						source: {
							_tag: 'Modpack',
							where: { _tag: 'Core', coreId, name: '' },
							instanceId: server.serverId,
						},
						title: t(followed ? messages.instanceContent : messages.modpackContent),
						sourceName: name,
						sourceIconUrl: null,
						sides: followed === null,
						refused: busy,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(LinkedModpackContent.layer, FollowServers.layer, UnlinkInstance.layer),
		),
	)
