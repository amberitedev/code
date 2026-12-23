import { Cores } from '@amberite/client-runtime/core'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { CoreServers } from '@amberite/client-runtime/servers'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { onCore } from '../../servers/onCore.ts'
import { PublishModal } from './PublishModal.ts'

const messages = defineMessages({
	push: {
		id: 'app.instance.admonitions.shared-instance.publish-button',
		defaultMessage: 'Push update',
	},
	pushing: {
		id: 'app.instance.admonitions.shared-instance.publishing-button',
		defaultMessage: 'Pushing...',
	},
	reviewing: {
		id: 'app.instance.admonitions.shared-instance.reviewing-button',
		defaultMessage: 'Reviewing...',
	},
	playersHeader: {
		id: 'instance.linked-servers.players-online.header',
		defaultMessage: 'Players are online',
	},
	playersBody: {
		id: 'instance.linked-servers.players-online.body',
		defaultMessage:
			'{count, plural, one {# player is} other {# players are}} on the server. Restarting now disconnects them.',
	},
	restartNow: {
		id: 'instance.linked-servers.players-online.restart-now',
		defaultMessage: 'Restart now',
	},
	applyOnNextStop: {
		id: 'instance.linked-servers.players-online.apply-on-next-stop',
		defaultMessage: 'Apply on next stop',
	},
	pushedTitle: { id: 'instance.linked-servers.pushed.title', defaultMessage: 'Update pushed' },
	pushedText: {
		id: 'instance.linked-servers.pushed.text',
		defaultMessage: 'A running server takes it the next time it stops.',
	},
	pushedRestartText: {
		id: 'instance.linked-servers.pushed.restart-text',
		defaultMessage: 'A running server restarts to apply it.',
	},
	failedTitle: {
		id: 'instance.linked-servers.push-failed.title',
		defaultMessage: 'Server not updated',
	},
	failedText: {
		id: 'instance.linked-servers.push-failed.text',
		defaultMessage: 'Could not update {servers}.',
	},
})

const LinkedServer = Schema.Struct({
	coreId: Schema.String,
	serverId: Schema.String,
	name: Schema.String,
	players: Schema.Number,
})

const Message = UiSchema.TaggedEnum({
	ClickedPush: {},
	AnsweredRestart: { restart: Schema.NullOr(Schema.Boolean) },
	ClosedReview: { pushed: Schema.NullOr(Schema.String) },
	Followed: {
		restart: Schema.Boolean,
		failed: Schema.Array(Schema.String),
		problem: Schema.String,
	},
})

/** Has every linked server apply the share's latest version, and says which could not be told. */
export class PushToServers extends Command.Service<PushToServers>()('sharing/PushToServers', {
	args: {
		instanceId: Schema.String,
		instanceName: Schema.String,
		sharedInstanceId: Schema.String,
		servers: Schema.Array(LinkedServer),
		restart: Schema.Boolean,
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ servers, ...follow }) =>
					Effect.partition(servers, ({ coreId, serverId, name }) =>
						onCore(cores, coreId, (core) => core.FollowInstance({ serverId, ...follow })).pipe(
							Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
								Effect.fail({ name, problem: causeMessage(cause) }),
							),
						),
					).pipe(
						Effect.map(([, failed]) =>
							Message.Followed({
								restart: follow.restart,
								failed: failed.map(({ name }) => name),
								problem: failed[0]?.problem ?? '',
							}),
						),
					),
		),
	)
}

/**
 * An instance's one "Push update" button. It opens the review, which publishes a version of the
 * instance's share for its friends and for the servers that follow it, which then restart to apply
 * it. It asks first when players are on them.
 */
export const InstancePushButtonNoDeps = Html.component({
	name: 'InstancePushButton',
	props: Schema.Struct({ instanceId: Schema.String, instanceName: Schema.String }),
	model: Schema.Struct({
		asking: Schema.Boolean,
		/** Whether the servers restart to apply it, while the review is open. */
		reviewing: Schema.NullOr(Schema.Struct({ restart: Schema.Boolean })),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) =>
				(AsyncResult.getOrElse(queries.cores, () => null) ?? []).map(({ id }) => ({ coreId: id })),
		},
	},
}).make({
	init: () => ({ asking: false, reviewing: null }),
	update: {
		ClickedPush: ($) =>
			playersOn(linkedTo($.queries.servers, $.props.instanceId)) > 0
				? $.evolve({ asking: true })
				: $.evolve({ reviewing: { restart: true } }),
		AnsweredRestart: ($, { restart }) =>
			$.evolve({ asking: false, reviewing: restart === null ? null : { restart } }),
		ClosedReview: ($, { pushed }) => {
			const { instanceId, instanceName } = $.props
			const servers = linkedTo($.queries.servers, instanceId)
			const closed = $.evolve({ reviewing: null })
			return pushed === null || servers.length === 0
				? closed
				: closed.run(
						PushToServers.make({
							instanceId,
							instanceName,
							sharedInstanceId: pushed,
							servers,
							restart: $.model.reviewing?.restart ?? false,
						}),
					)
		},
		Followed: ($, { restart, failed, problem }) => {
			const t = $.reads.intl.formatMessage
			return $.send(
				Notifications,
				NotificationChange.Added({
					notification:
						failed.length > 0
							? {
									type: 'error',
									title: t(messages.failedTitle),
									text: `${t(messages.failedText, { servers: failed.join(', ') })} ${problem}`,
								}
							: {
									type: 'success',
									title: t(messages.pushedTitle),
									text: t(restart ? messages.pushedRestartText : messages.pushedText),
								},
				}),
			)
		},
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const servers = linkedTo(h.queries.servers, h.props.instanceId)
		const pushing = h.isRunning(PushToServers)
		return h.div.class('contents').children(
			Button(h, { size: 'lg', disabled: pushing || model.reviewing !== null })
				.on('click', Message.ClickedPush())
				.children(
					UploadIcon(h).attr('aria-hidden', 'true'),
					t(
						pushing
							? messages.pushing
							: model.reviewing !== null
								? messages.reviewing
								: messages.push,
					),
				),
			model.reviewing !== null &&
				PublishModal(h, {
					key: 'publish',
					// The Core of the first server that follows it keeps the share's home copy.
					props: {
						instanceId: h.props.instanceId,
						serverCoreId: servers[0]?.coreId ?? null,
					},
					onEmit: { Closed: ({ pushed }) => Message.ClosedReview({ pushed }) },
				}),
			NewModal(h, {
				key: 'players',
				props: { open: model.asking, header: t(messages.playersHeader) },
				onEmit: {
					Hide: () => Message.AnsweredRestart({ restart: null }),
					AfterHide: () => undefined,
				},
				slots: {
					body: h.div.class('flex max-w-[30rem] flex-col gap-6').children(
						h.p.class('m-0').children(t(messages.playersBody, { count: playersOn(servers) })),
						h.div.class('flex flex-wrap justify-end gap-2').children(
							Button(h, { type: 'outlined' })
								.on('click', Message.AnsweredRestart({ restart: null }))
								.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							Button(h, { type: 'outlined' })
								.on('click', Message.AnsweredRestart({ restart: false }))
								.children(t(messages.applyOnNextStop)),
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.AnsweredRestart({ restart: true }))
								.children(UpdatedIcon(h).attr('aria-hidden', 'true'), t(messages.restartNow)),
						),
					),
				},
			}),
		)
	},
})

/** The servers that follow the instance. A Core that is off counts, so its push fails out loud. */
const linkedTo = (
	cores: ReadonlyArray<{
		readonly args: typeof CoreServers.args.Type
		readonly result: AsyncResult.AsyncResult<typeof CoreServers.success.Type, unknown>
	}>,
	instanceId: string,
) =>
	cores.flatMap(({ args, result }) =>
		AsyncResult.getOrElse(result, () => [])
			.filter(({ linkedInstance }) => linkedInstance?.id === instanceId)
			.map(({ serverId, name, players }) => ({
				coreId: args.coreId,
				serverId,
				name,
				players: players?.length ?? 0,
			})),
	)

const playersOn = (servers: ReadonlyArray<typeof LinkedServer.Type>) =>
	servers.reduce((sum, { players }) => sum + players, 0)

export const InstancePushButton = InstancePushButtonNoDeps.pipe(
	Component.provide(Layer.mergeAll(AccountCores.layer, CoreServers.layer, PushToServers.layer)),
)
