import { LinkedModpackContent } from '@amberite/client-runtime/queries/content/InstanceContent'
import { Server } from '@amberite/contracts/core'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { UnlinkModpack } from '../../content/components/LinkedModpackCard.ts'
import { ManagedCard } from '../../content/components/ManagedCard.ts'
import { ManagedContentModal } from '../../content/components/ManagedContentModal.ts'
import { AppRoute } from '../../routes.ts'
import { FollowServer } from './ServerPush.ts'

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
	updateWaiting: {
		id: 'hosting.content.instance.update-waiting',
		defaultMessage: 'Update applies when the server stops',
	},
	updateFailed: {
		id: 'hosting.content.instance.update-failed-status',
		defaultMessage: 'Last update failed',
	},
	unlinkHeader: { id: 'content.confirm-unlink.header', defaultMessage: 'Unlink modpack' },
	unlinkBody: {
		id: 'content.confirm-unlink.admonition-body',
		defaultMessage:
			'Mods and content will be merged with what you added on top of the modpack, and it will stop receiving updates.',
	},
	unlinkButton: { id: 'content.confirm-unlink.unlink-button', defaultMessage: 'Unlink' },
	unlinkFailed: {
		id: 'hosting.content.failed-to-unlink',
		defaultMessage: 'Failed to unlink modpack',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedView: {},
	ClosedView: {},
	ClickedApply: {},
	ClickedUnlink: {},
	ClosedUnlink: {},
	ConfirmedUnlink: {},
	Done: {},
	Failed: { action: Schema.Literals(['apply', 'unlink']), reason: Schema.String },
})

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
	model: Schema.Struct({ viewing: Schema.Boolean, unlinking: Schema.Boolean }),
	message: Message,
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
		init: () => ({ viewing: false, unlinking: false }),
		update: {
			ClickedView: ($) => $.evolve({ viewing: true }),
			ClosedView: ($) => $.evolve({ viewing: false }),
			ClickedApply: ($) => {
				const { coreId, server } = $.props
				const followed = server.linkedInstance
				if (followed === null || followed.sharedInstanceId === null) return $.model
				return $.run(
					FollowServer.make({
						serverId: server.serverId,
						follow: {
							coreId,
							instanceId: followed.id,
							instanceName: followed.name,
							sharedInstanceId: followed.sharedInstanceId,
						},
						restart: true,
					}).pipe(
						Command.map((outcome) =>
							outcome._tag === 'Failed'
								? Message.Failed({ action: 'apply', reason: outcome.message })
								: Message.Done(),
						),
					),
				)
			},
			ClickedUnlink: ($) => $.evolve({ unlinking: true }),
			ClosedUnlink: ($) => $.evolve({ unlinking: false }),
			ConfirmedUnlink: ($) =>
				$.evolve({ unlinking: false }).run(
					UnlinkModpack.make({
						where: { _tag: 'Core', coreId: $.props.coreId, name: '' },
						instanceId: $.props.server.serverId,
					}).pipe(
						Command.map((outcome) =>
							outcome._tag === 'Failed'
								? Message.Failed({ action: 'unlink', reason: outcome.reason })
								: Message.Done(),
						),
					),
				),
			Done: ($) => $.model,
			Failed: ($, { action, reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(
								action === 'apply' ? messages.applyFailed : messages.unlinkFailed,
							),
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
			const applying = h.isRunning(FollowServer)
			const disabled = busy !== undefined || applying || h.isRunning(UnlinkModpack)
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
							...(actionLabel !== undefined && isOwner
								? {
										action: {
											label: actionLabel,
											icon: RefreshCwIcon,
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
							menu: isOwner
								? [
										{
											label: t(messages.unlinkHeader),
											icon: UnlinkIcon,
											onClick: Message.ClickedUnlink(),
										},
									]
								: [],
						}),
				ConfirmModal(h, {
					key: 'unlink',
					props: {
						open: model.unlinking,
						title: t(messages.unlinkHeader),
						description: t(messages.unlinkBody),
						proceedLabel: t(messages.unlinkButton),
						proceedIcon: UnlinkIcon,
						markdown: false,
					},
					onEmit: {
						Proceed: () => Message.ConfirmedUnlink(),
						Hide: () => Message.ClosedUnlink(),
						AfterHide: () => undefined,
					},
				}),
				ManagedContentModal(h, {
					key: 'view',
					props: {
						open: model.viewing,
						where: { _tag: 'Core', coreId, name: '' },
						instanceId: server.serverId,
						title: t(followed ? messages.instanceContent : messages.modpackContent),
						sourceName: name,
						sourceIconUrl: null,
					},
					onEmit: { Closed: () => Message.ClosedView() },
				}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(LinkedModpackContent.layer, FollowServer.layer, UnlinkModpack.layer),
		),
	)
