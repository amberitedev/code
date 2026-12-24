import { Server } from '@amberite/contracts/core'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SetUpServer, SetupPlan } from '../setUpServer.ts'
import { WorldChanges } from '../world.ts'
import { ServerSetup } from './setup/ServerSetup.ts'

const messages = defineMessages({
	failed: { id: 'servers.setup.reinstall-failed.title', defaultMessage: 'Reinstall Failed' },
})

const Message = UiSchema.TaggedEnum({
	Finished: { plan: SetupPlan, world: WorldChanges },
	Done: {},
	Failed: { reason: Schema.String },
	RequestedClose: {},
})

const ServerSetupModalEvents = UiSchema.TaggedEnum({
	/** The server is set up, or its modpack is installing. Sent just before `Closed`. */
	Done: {},
	/** It closed. The parent sets `open` false. */
	Closed: {},
})

/**
 * Sets up a server that is there: one with nothing installed, or one that starts over, which asks
 * in red and offers a backup first.
 */
export const ServerSetupModal = Html.component({
	name: 'ServerSetupModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		coreId: Schema.String,
		coreName: Schema.String,
		server: Server,
	}),
	/** `first` while a server with nothing installed is set up, which installs before that ends. */
	model: Schema.Struct({ first: Schema.Boolean }),
	message: Message,
	events: ServerSetupModalEvents,
	restore: () => ({ first: false }),
	reads: { intl: I18n },
})
	.make({
		init: () => ({ first: false }),
		update: {
			Finished: ($, { plan, world }) => {
				const { coreId, coreName, server } = $.props
				return $.evolve({ first: server.needsSetup }).run(
					SetUpServer.make({
						coreId,
						coreName,
						serverId: server.serverId,
						loader: server.loader,
						gameVersion: server.gameVersion,
						linked: server.linkedInstance !== null,
						plan,
						world,
					}).pipe(
						Command.match({
							onSuccess: () => Message.Done(),
							onFailure: ({ reason }) => Message.Failed({ reason }),
						}),
					),
				)
			},
			Done: ($) =>
				$.evolve({ first: false })
					.emit(ServerSetupModalEvents.Done())
					.emit(ServerSetupModalEvents.Closed()),
			Failed: ($, { reason }) =>
				$.evolve({ first: false }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
						},
					}),
				),
			RequestedClose: ($) => $.emit(ServerSetupModalEvents.Closed()),
		},
		view: (h, model) => {
			const { open, coreId, server } = h.props
			const { loader, gameVersion, needsSetup, serverId } = server
			return ServerSetup(h, {
				props: {
					open,
					reset: needsSetup || model.first ? null : { coreId, serverId },
					initial: loader === null || loader === 'vanilla' ? null : { loader, gameVersion },
					instance: null,
					running: h.isRunning(SetUpServer),
				},
				onEmit: {
					Finished: ({ plan, world }) => Message.Finished({ plan, world }),
					Closed: () => Message.RequestedClose(),
				},
			})
		},
	})
	.pipe(Component.provide(SetUpServer.layer))
