import { current } from '@amberite/client-runtime/calls'
import { Engine } from '@amberite/client-runtime/engine'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { CoreServers } from '@amberite/client-runtime/servers'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FollowServers, followProblemText } from '../follow-servers.ts'
import { coresOf, linkedServers } from '../linked-servers.ts'
import { FinishedPush, Pushes, StartedPush } from '../pushes.ts'
import { ShareFailed, shareFailed, shareFailedNotification } from '../share-errors.ts'
import { PublishModal } from './PublishModal.ts'

const messages = defineMessages({
	pushedTitle: { id: 'instance.linked-servers.pushed.title', defaultMessage: 'Update pushed' },
	pushedText: {
		id: 'instance.linked-servers.pushed.text',
		defaultMessage: 'A running server takes it the next time it stops.',
	},
	pushedRestartText: {
		id: 'instance.linked-servers.pushed.restart-text',
		defaultMessage: 'A running server restarts to apply it.',
	},
	pushFailedTitle: {
		id: 'instance.linked-servers.push-failed.title',
		defaultMessage: 'Server not updated',
	},
	pushFailedText: {
		id: 'instance.linked-servers.push-failed.text',
		defaultMessage: 'Could not update {servers}.',
	},
})

/** The share a push goes to. A member's instance only has servers apply it. */
const Target = Schema.Struct({ sharedInstanceId: Schema.String, owner: Schema.Boolean })

/** The instance's share, made first when it only has servers so far. */
export class FindShare extends Command.Service<FindShare>()('sharing/FindShare', {
	args: { instanceId: Schema.String },
	success: Target,
	error: ShareFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					Effect.gen(function* () {
						const instances = yield* current(engine.WatchInstances())
						const share =
							Option.getOrElse(instances, () => []).find(({ id }) => id === instanceId)
								?.sharedInstance ?? (yield* engine.EnsureSharedInstance({ instanceId }))
						return { sharedInstanceId: share.id, owner: share.role === 'owner' }
					}).pipe(Effect.mapError(shareFailed)),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	FoundShare: { target: Target },
	FailedShare: { failed: ShareFailed },
	ClosedReview: {
		pushed: Schema.NullOr(Schema.String),
		restart: Schema.optional(Schema.Boolean),
	},
	Followed: { restart: Schema.Boolean, result: FollowServers.success },
})

/** One push from its review to the servers applying it. */
export const InstancePushNoDeps = Html.component({
	name: 'InstancePush',
	props: Schema.Struct({ instanceId: Schema.String, instanceName: Schema.String }),
	model: Schema.Struct({ target: Schema.NullOr(Target) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		cores: { query: AccountCores, args: () => ({}) },
		servers: {
			queryMany: CoreServers,
			args: ({ queries }) => coresOf(queries.cores).map(({ id }) => ({ coreId: id })),
		},
	},
}).make({
	init: ($) =>
		$.set({ target: null }).run(
			FindShare.make({ instanceId: $.props.instanceId }).pipe(
				Command.match({
					onSuccess: (target) => Message.FoundShare({ target }),
					onFailure: (failed) => Message.FailedShare({ failed }),
				}),
			),
		),
	update: ($, message) => {
		const { instanceId, instanceName } = $.props
		const finished = FinishedPush({ instanceId })
		return Message.match(message, {
			FoundShare: ({ target }) => $.evolve({ target }),
			FailedShare: ({ failed }) =>
				$.send(Notifications, shareFailedNotification($.reads.intl, failed, true)).send(
					Pushes,
					finished,
				),
			ClosedReview: ({ pushed, restart = false }) => {
				const servers = linkedServers(instanceId, $.queries.cores, $.queries.servers)
				return pushed === null || servers.length === 0
					? $.send(Pushes, finished)
					: $.send(Pushes, StartedPush({ instanceId })).run(
							FollowServers.make({
								servers: servers.map(({ coreId, serverId, name }) => ({ coreId, serverId, name })),
								instanceId,
								instanceName,
								sharedInstanceId: pushed,
								restart,
							}).pipe(Command.map((result) => Message.Followed({ restart, result }))),
						)
			},
			Followed: ({ restart, result: { failed } }) => {
				const t = $.reads.intl.formatMessage
				const problem = failed[0]?.problem
				return $.send(
					Notifications,
					NotificationChange.Added({
						notification:
							problem === undefined
								? {
										type: 'success',
										title: t(messages.pushedTitle),
										text: t(restart ? messages.pushedRestartText : messages.pushedText),
									}
								: {
										type: 'error',
										title: t(messages.pushFailedTitle),
										text: `${t(messages.pushFailedText, {
											servers: failed.map(({ name }) => name).join(', '),
										})} ${followProblemText($.reads.intl, problem)}`,
									},
					}),
				).send(Pushes, finished)
			},
		})
	},
	view: (h, { target }) => {
		const { instanceId } = h.props
		const servers = linkedServers(instanceId, h.queries.cores, h.queries.servers)
		return h.div.class('contents').children(
			target !== null &&
				PublishModal(h, {
					key: 'review',
					props: {
						instanceId,
						serverCoreId: servers.find(({ online }) => online)?.coreId ?? null,
						servers,
						memberOf: target.owner ? undefined : target.sharedInstanceId,
					},
					onEmit: { Closed: ({ pushed, restart }) => Message.ClosedReview({ pushed, restart }) },
				}),
		)
	},
})

const InstancePush = InstancePushNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(AccountCores.layer, CoreServers.layer, FindShare.layer, FollowServers.layer),
	),
)

/** Runs the pushes `ProvidePushes` keeps. */
export const AppPushes = Html.component({
	name: 'AppPushes',
	model: Schema.Null,
	message: Schema.Never,
	reads: { pushes: Pushes },
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		h.div
			.class('contents')
			.children(
				h.reads.pushes.ongoing.map(({ instanceId, instanceName }) =>
					InstancePush(h, { key: instanceId, props: { instanceId, instanceName } }),
				),
			),
})
