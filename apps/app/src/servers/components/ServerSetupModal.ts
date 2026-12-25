import { Server } from '@amberite/contracts/core'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute, type SetupFrom } from '../../routes.ts'
import { PickedProject } from '../../shell/new-instance.ts'
import { SetUpServer, SetupPlan } from '../setUpServer.ts'
import { WorldChanges } from '../world.ts'
import { ServerSetup } from './setup/ServerSetup.ts'

const messages = defineMessages({
	failed: { id: 'servers.setup.reinstall-failed.title', defaultMessage: 'Reinstall Failed' },
	failedText: {
		id: 'servers.setup.reinstall-failed.text',
		defaultMessage: 'An unexpected error occurred while reinstalling. Please try again later.',
	},
})

const Message = UiSchema.TaggedEnum({
	Finished: { plan: SetupPlan, world: WorldChanges },
	Done: { plan: SetupPlan },
	Failed: {},
	ClickedBrowse: {},
	RequestedClose: {},
})

const ServerSetupModalEvents = UiSchema.TaggedEnum({
	/** The server is set up, or its modpack is installing. Sent just before `Closed`. */
	Done: { plan: SetupPlan },
	/** It closed. The parent sets `open` false. */
	Closed: {},
})

/** Opens Browse to pick what a server is set up with. */
export const browseForServer = (coreId: string, serverId: string, from: SetupFrom) =>
	Router.push(AppRoute, {
		_tag: 'Browse',
		params: { projectType: 'modpack' },
		search: { i: serverId, core: coreId, from },
	}).pipe(Command.asNoop)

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
		/** The project picked in Browse to set it up with. */
		project: Schema.optional(Schema.NullOr(PickedProject)),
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
							onSuccess: () => Message.Done({ plan }),
							onFailure: () => Message.Failed(),
						}),
					),
				)
			},
			Done: ($, { plan }) =>
				$.evolve({ first: false })
					.emit(ServerSetupModalEvents.Done({ plan }))
					.emit(ServerSetupModalEvents.Closed()),
			Failed: ($) =>
				$.evolve({ first: false }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: $.reads.intl.formatMessage(messages.failed),
							text: $.reads.intl.formatMessage(messages.failedText),
						},
					}),
				),
			ClickedBrowse: ($) => {
				const { coreId, server } = $.props
				return $.emit(ServerSetupModalEvents.Closed()).run(
					browseForServer(
						coreId,
						server.serverId,
						server.needsSetup ? 'onboarding' : 'reset-server',
					),
				)
			},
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
					project: h.props.project,
					running: h.isRunning(SetUpServer),
				},
				onEmit: {
					Finished: ({ plan, world }) => Message.Finished({ plan, world }),
					Browse: () => Message.ClickedBrowse(),
					Closed: () => Message.RequestedClose(),
				},
			})
		},
	})
	.pipe(Component.provide(SetUpServer.layer))
