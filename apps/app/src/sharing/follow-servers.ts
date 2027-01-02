import { Cores } from '@amberite/client-runtime/core'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

const messages = defineMessages({
	coreSignedOut: {
		id: 'instance.linked-servers.push-failed.signed-out',
		defaultMessage: 'Your Core is not signed in to this account. Add it again from Core settings.',
	},
	coreProblem: {
		id: 'instance.linked-servers.push-failed.problem',
		defaultMessage: 'Your Core ran into a problem. Try again in a moment.',
	},
})

/** Why a Core would not do what was asked: one the App words itself, or a sentence. */
export const FollowProblem = Schema.Union([
	Schema.Literals(['coreSignedOut', 'coreProblem']),
	Schema.Struct({ sentence: Schema.String }),
])

export const followProblem = (error: {
	readonly _tag: string
	readonly message: string
}): typeof FollowProblem.Type =>
	error._tag === 'RpcClientError'
		? { sentence: error.message }
		: error._tag === 'SessionEnded' || error._tag === 'Forbidden'
			? 'coreSignedOut'
			: 'coreProblem'

/** Has each server apply the share's latest version. Answers the ones that would not. */
export class FollowServers extends Command.Service<FollowServers>()('sharing/FollowServers', {
	args: {
		servers: Schema.Array(
			Schema.Struct({ coreId: Schema.String, serverId: Schema.String, name: Schema.String }),
		),
		instanceId: Schema.String,
		instanceName: Schema.String,
		sharedInstanceId: Schema.String,
		restart: Schema.Boolean,
	},
	success: Schema.Struct({
		failed: Schema.Array(Schema.Struct({ name: Schema.String, problem: FollowProblem })),
	}),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ servers, ...push }) =>
					Effect.forEach(servers, ({ coreId, serverId, name }) =>
						Effect.scoped(
							Effect.flatMap(cores.client(coreId), (core) =>
								core.FollowInstance({ serverId, ...push }),
							),
						).pipe(
							Effect.as([]),
							Effect.catch((error) =>
								Effect.as(Effect.logWarning(`Could not push to server ${serverId}`, error), [
									{ name, problem: followProblem(error) },
								]),
							),
						),
					).pipe(Effect.map((failed) => ({ failed: failed.flat() }))),
		),
	)
}

/** What to do about a Core that would not do what was asked. */
export const followProblemText = (intl: VIntl, problem: typeof FollowProblem.Type) =>
	typeof problem === 'string' ? intl.formatMessage(messages[problem]) : problem.sentence
