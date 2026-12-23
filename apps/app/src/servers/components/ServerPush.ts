import { Cores } from '@amberite/client-runtime/core'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { answer } from '../servers.ts'

/** What a server is told to apply after a push: the latest version of its instance's share. */
const Follow = Schema.Struct({
	coreId: Schema.String,
	instanceId: Schema.String,
	instanceName: Schema.String,
	sharedInstanceId: Schema.String,
})

const Message = UiSchema.TaggedEnum({
	ClickedPush: {},
	/** Null closes the question. */
	AnsweredRestart: { restart: Schema.NullOr(Schema.Boolean) },
	/** The share's id once the push went through. */
	ClosedPush: { pushed: Schema.NullOr(Schema.String) },
	Followed: { restart: Schema.Boolean },
	Failed: { message: Schema.String },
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
							(message) => Message.Failed({ message }),
						),
					),
		),
	)
}

/** Pushes the instance a server follows, then has the server apply it. */
export const ServerPush = Html.component({
	name: 'ServerPush',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		instanceId: Schema.String,
		instanceName: Schema.String,
		/** Players on the server, whom a restart disconnects. */
		players: Schema.Number,
		disabled: Schema.Boolean,
	}),
	model: Schema.Struct({
		asking: Schema.Boolean,
		/** Whether the server restarts to apply, while the push is open. */
		pushing: Schema.NullOr(Schema.Struct({ restart: Schema.Boolean })),
	}),
	message: Message,
})
	.make({
		init: () => ({ asking: false, pushing: null }),
		update: {
			ClickedPush: ($) =>
				$.props.players > 0 ? $.evolve({ asking: true }) : $.evolve({ pushing: { restart: true } }),
			AnsweredRestart: ($, { restart }) =>
				$.evolve({ asking: false, pushing: restart === null ? null : { restart } }),
			ClosedPush: ($, { pushed }) => {
				const { pushing } = $.model
				if (pushed === null || pushing === null) return $.evolve({ pushing: null })
				const { coreId, serverId, instanceId, instanceName } = $.props
				return $.evolve({ pushing: null }).run(
					FollowServer.make({
						serverId,
						follow: { coreId, instanceId, instanceName, sharedInstanceId: pushed },
						restart: pushing.restart,
					}),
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
			Failed: ($, { message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: { title: 'Server not updated', text: message, type: 'error' },
					}),
				),
		},
		view: (h, model) => {
			const { players } = h.props
			return h.div.class('contents').children(
				Button(h, { size: 'xl', disabled: h.props.disabled })
					.on('click', Message.ClickedPush())
					.children(UploadIcon(h).attr('aria-hidden', 'true'), 'Push update'),
				model.pushing !== null &&
					PublishModal(h, {
						key: 'push',
						props: { instanceId: h.props.instanceId, serverCoreId: h.props.coreId },
						onEmit: { Closed: ({ pushed }) => Message.ClosedPush({ pushed }) },
					}),
				NewModal(h, {
					key: 'players',
					props: { open: model.asking, header: 'Players are online', maxWidth: '30rem' },
					onEmit: {
						Hide: () => Message.AnsweredRestart({ restart: null }),
						AfterHide: () => undefined,
					},
					slots: {
						body: h.div.class('flex flex-col gap-6').children(
							h.p
								.class('m-0')
								.children(
									`${players === 1 ? '1 player is' : `${players} players are`} on the server. Restarting now disconnects them.`,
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
	.pipe(Component.provide(FollowServer.layer))
